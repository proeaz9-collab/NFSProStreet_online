#!/usr/bin/env node
// A local server for ProStreet's wasm build (scripts/build_wasm.sh) in the page's host (src/host): the test pages
// (dist-dev, dist), the module, and the game folder as the I/O worker reads it (io-worker.ts loadManifest,
// fetchBlock).  For a local machine only: it serves files from the checkout, which hold the game's data.
//
//   node web/tools/serve-prostreet.mjs [--port 8080] [--root <checkout>]
//
// Routes:
//   /prostreet.wasm             out/wasm/prostreet.wasm
//   /data-manifest              the files under game/ and artifacts/nfs.exe.unpacked: {files:[{p,s,m}], blocks}
//   /data/<path>?b=I&n=N        1 MiB blocks I .. I+N-1 of a listed file (a 200 of exactly those bytes)
//   /data/<path>                a listed file, with Range
//   /seed-manifest, /seed/<p>   the files of savedata.base, a saved profile (hostcheck.html?seed)
//   anything else               web/dist-dev, then web/dist
// Every answer carries COOP/COEP, which shared memory (the guest's threads) needs.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachLanSwitch } from './lan-switch.mjs';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const WEB = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ROOT = path.resolve(opt('--root', path.dirname(WEB)));
const PORT = +opt('--port', 8080);
const BLOCK = 1048576;

// the game folder and the image the runtime boots from; nothing else of the checkout is served
function walk(rel, out) {
  const abs = path.join(ROOT, rel);
  let st;
  try { st = fs.statSync(abs); } catch { return; }
  if (st.isDirectory()) {
    out.push({ p: rel, d: 1 });
    for (const name of fs.readdirSync(abs)) {
      // a name that is not UTF-8 would not survive the JSON (or WASI): leave it out
      if (Buffer.from(name, 'utf8').toString('utf8') !== name || name.includes('�')) continue;
      walk(rel + '/' + name, out);
    }
  } else if (st.isFile()) out.push({ p: rel, s: st.size, m: Math.floor(st.mtimeMs / 1000) });
}
function scanData() {
  const files = [];
  for (const top of ['game', 'artifacts/nfs.exe.unpacked']) walk(top, files);
  if (files.some(f => f.p === 'artifacts/nfs.exe.unpacked')) files.unshift({ p: 'artifacts', d: 1 });
  const listed = new Map(files.filter(f => !f.d).map(f => [f.p, f]));
  const manifest = JSON.stringify({ files, blocks: { url: '/data/', size: BLOCK, max: 1 } });
  return { files, listed, manifest };
}
let catalog = scanData();

// /seed-manifest, /seed/<path>: a saved profile (savedata.base, as the native runs restore it) that the test page
// copies into the browser's save folder before the game starts (hostcheck.html?seed)
const seedFiles = [];
walk('savedata.base', seedFiles);
const seeds = new Map(seedFiles.filter(f => !f.d).map(f => [f.p.slice('savedata.base/'.length), f]));
const seedManifest = JSON.stringify([...seeds.keys()]);
console.log(`serving ${catalog.listed.size} game files from ${ROOT} on http://localhost:${PORT}/`);

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.map': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
function head(res, code, type, len, extra = {}) {
  res.writeHead(code, { 'Content-Type': type, 'Content-Length': len, 'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Resource-Policy': 'same-origin', 'Cache-Control': 'no-store', ...extra });
}
function sendFile(req, res, abs, type, from = 0, to = -1, code = 200, extra = {}) {
  let size;
  try {
    size = fs.statSync(abs).size;
  } catch {
    return fail(res, 404);
  }
  if (to < 0) to = size - 1;
  head(res, code, type, Math.max(0, to - from + 1), extra);
  if (req.method === 'HEAD' || to < from) return res.end();
  const stream = fs.createReadStream(abs, { start: from, end: to });
  stream.on('error', () => fail(res, 500));
  stream.pipe(res);
}
const fail = (res, code) => { head(res, code, 'text/plain', 0); res.end(); };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const p = decodeURIComponent(u.pathname);
  if (p === '/lan') {
    const body = JSON.stringify({ ok: true, peers: lan.peerCount(), players: lan.peerList() });
    head(res, 200, 'application/json', Buffer.byteLength(body));
    return res.end(body);
  }
  // /play: the local play page with this server's routes filled in (its own ?key=value override the defaults;
  // ?perf=0 turns the frame-cost overlay off).  The welcome page's play links point at the hosted build instead.
  if (p === '/play') {
    const params = new URLSearchParams({
      wasm: '/prostreet.wasm', pages: '40960', pool: '32', preopen: '.', savepreopen: '/savedata',
      save: 'prostreet-save', gpu: '1', arg: 'artifacts/nfs.exe.unpacked', perf: '1',
    });
    params.append('env', 'PROSTREET_GPU=1');
    for (const [k, v] of u.searchParams) if (k === 'env') params.append(k, v); else params.set(k, v);
    head(res, 302, 'text/plain', 0, { Location: `/test/hostcheck.html?${params}` });
    return res.end();
  }
  if (p === '/prostreet.wasm') {
    const wasmPath = path.join(ROOT, 'out/wasm/prostreet.wasm');
    if (!fs.existsSync(wasmPath)) {
      console.warn(`[serve] 404: ${wasmPath} not found.`);
      console.warn(`[serve] Build it with scripts/build_wasm.sh or place prostreet.wasm in out/wasm/\n`);
      head(res, 404, 'text/plain', 0);
      return res.end(`404: ${wasmPath} not found. Please build it with scripts/build_wasm.sh or provide a wasm binary.`);
    }
    return sendFile(req, res, wasmPath, 'application/wasm');
  }
  if (p === '/seed-manifest') { head(res, 200, 'application/json', Buffer.byteLength(seedManifest)); return res.end(seedManifest); }
  if (p.startsWith('/seed/')) {
    const f = seeds.get(p.slice(6));
    return f ? sendFile(req, res, path.join(ROOT, f.p), 'application/octet-stream') : fail(res, 404);
  }
  if (p === '/data-manifest') {
    catalog = scanData();
    head(res, 200, 'application/json', Buffer.byteLength(catalog.manifest));
    return res.end(catalog.manifest);
  }
  if (p.startsWith('/data/')) {
    let f = catalog.listed.get(p.slice(6));
    if (!f) {
      catalog = scanData();
      f = catalog.listed.get(p.slice(6));
    }
    if (!f) return fail(res, 404);
    const abs = path.join(ROOT, f.p);
    if (u.searchParams.has('b')) {
      const b = +u.searchParams.get('b'), n = +(u.searchParams.get('n') ?? 1);
      const from = b * BLOCK, to = Math.min((b + n) * BLOCK, f.s) - 1;
      if (!(b >= 0 && n >= 1) || from >= f.s) return fail(res, 416);
      return sendFile(req, res, abs, 'application/octet-stream', from, to);
    }
    const m = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (m) {
      const from = +m[1], to = m[2] ? Math.min(+m[2], f.s - 1) : f.s - 1;
      if (from >= f.s) return fail(res, 416);
      return sendFile(req, res, abs, 'application/octet-stream', from, to, 206, { 'Content-Range': `bytes ${from}-${to}/${f.s}`, 'Accept-Ranges': 'bytes' });
    }
    return sendFile(req, res, abs, 'application/octet-stream');
  }
  for (const dir of ['dist-dev', 'dist']) {
    let abs = path.join(WEB, dir, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
    if (!abs.startsWith(path.join(WEB, dir))) return fail(res, 403);
    try {
      if (fs.statSync(abs).isDirectory()) {
        const welcome = path.join(abs, 'welcome.html');
        abs = fs.existsSync(welcome) ? welcome : path.join(abs, 'index.html');
      }
    } catch { continue; }
    if (fs.existsSync(abs)) return sendFile(req, res, abs, TYPES[path.extname(abs)] ?? 'application/octet-stream');
  }
  fail(res, 404);
});
const lan = attachLanSwitch(server);
server.listen(PORT, '127.0.0.1');
