#!/usr/bin/env node
// Generates data-manifest.json for Cloudflare R2 deployment:
//   node web/tools/mkmanifest.mjs [--root <path>] [--out <output.json>]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const ROOT = path.resolve(opt('--root', process.cwd()));
const OUT = path.resolve(opt('--out', path.join(ROOT, 'data-manifest.json')));
const BLOCK = 1048576; // 1 MiB

function walk(rel, out) {
  const abs = path.join(ROOT, rel);
  let st;
  try { st = fs.statSync(abs); } catch { return; }
  if (st.isDirectory()) {
    out.push({ p: rel, d: 1 });
    for (const name of fs.readdirSync(abs)) {
      if (Buffer.from(name, 'utf8').toString('utf8') !== name || name.includes('')) continue;
      walk(rel + '/' + name, out);
    }
  } else if (st.isFile()) {
    out.push({ p: rel, s: st.size, m: Math.floor(st.mtimeMs / 1000) });
  }
}

const files = [];
for (const top of ['game', 'artifacts/nfs.exe.unpacked']) walk(top, files);
if (files.some(f => f.p === 'artifacts/nfs.exe.unpacked')) files.unshift({ p: 'artifacts', d: 1 });

const manifest = JSON.stringify({ files, blocks: { url: '/data/', size: BLOCK, max: 1 } }, null, 2);
fs.writeFileSync(OUT, manifest, 'utf8');
console.log(`Generated ${OUT} (${files.length} entries)`);
