// Host self-test page: runs a test module (?wasm=...) through the real host
// (pool, I/O worker, mounts) and reports its output; title becomes DONE.
import { startProcess } from '../host/process';
import { readWasmHeaderPages, wasmImportedMemoryPages } from '../host/wasm-mem';
import { attachNet } from '../net/index';
import { attachNetWorker } from '../net/remote';
import { mainBurn } from './burn';
import { allPads } from '../input/gamepad';
import { proStreetPadKeys } from '../input/prostreet-pad';
import { zip, unzip, type ZipEntry } from '../app/zip';

const q = new URLSearchParams(location.search);
const pre = document.createElement('pre'); document.body.append(pre);
const log = (s: string) => { pre.append(s + '\n'); console.log(s); };
const t0 = performance.now();
const wasmUrl = q.get('wasm') ?? '/test/hostcheck.wasm';
log(`loading wasm from ${wasmUrl}...`);
let mod: WebAssembly.Module;
let declaredPages: number | undefined;
try {
  const resp = await fetch(wasmUrl, { cache: 'no-cache' });
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
  }
  const ct = resp.headers.get('content-type') ?? '';
  if (resp.body && ct.toLowerCase().includes('application/wasm')) {
    const [s1, s2] = resp.body.tee();
    const [compiled, pages] = await Promise.all([
      WebAssembly.compileStreaming(new Response(s1, { status: resp.status, statusText: resp.statusText, headers: resp.headers })),
      readWasmHeaderPages(s2),
    ]);
    mod = compiled;
    if (pages !== null) declaredPages = pages;
  } else {
    const buf = new Uint8Array(await resp.arrayBuffer());
    declaredPages = wasmImportedMemoryPages(buf) ?? undefined;
    mod = await WebAssembly.compile(buf);
  }
  log(`compiled in ${(performance.now() - t0).toFixed(0)} ms`);
} catch (err) {
  log(`\n❌ Error loading WASM binary (${wasmUrl}):\n${err}`);
  log(`\nPlease ensure out/wasm/prostreet.wasm exists or build it with:\n  scripts/build_wasm.sh`);
  throw err;
}

const saveDir = q.get('save') ?? 'prostreet-save';
if (q.has('fresh') && q.get('fresh') === '1') {
  const root = await navigator.storage.getDirectory();
  for await (const [name] of root.entries()) if (name === saveDir) await root.removeEntry(name, { recursive: true });
}
// ?seed: the server's saved profile (/seed-manifest, serve-prostreet.mjs) copied into the save folder, as the native
// runs restore savedata.base before each run
if (q.has('seed') && q.get('seed') === '1') {
  const names = await (await fetch('/seed-manifest', { cache: 'no-store' })).json() as string[];
  let dir0 = await (await navigator.storage.getDirectory()).getDirectoryHandle(saveDir, { create: true });
  for (const name of names) {
    const parts = name.split('/');
    let d = dir0;
    for (const part of parts.slice(0, -1)) d = await d.getDirectoryHandle(part, { create: true });
    const w = await (await d.getFileHandle(parts[parts.length - 1], { create: true })).createWritable();
    await w.write(await (await fetch('/seed/' + name.split('/').map(encodeURIComponent).join('/'), { cache: 'no-store' })).arrayBuffer());
    await w.close();
  }
  log(`[seed] ${names.length} files of the saved profile copied in`);
}
// ?reg=/tests/web/seed/x.txt: registry seed, copied in as /save/registry.txt
async function preload(url: string, name: string) {
  const txt = await (await fetch(url, { cache: 'no-store' })).text();
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(saveDir, { create: true });
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(txt); await w.close();
}
const env0: Record<string, string> = {};
if (q.get('reg')) { await preload(q.get('reg')!, 'registry.txt'); env0.NFSU2_REGFILE = '/save/registry.txt'; }
// ?script=/tests/scripts/x.txt or script string: an autotest input script
const env: Record<string, string> = env0;
const script = q.get('script');
if (script) {
  let txt = script;
  if (script.startsWith('/') || script.startsWith('./') || script.startsWith('http')) {
    txt = await (await fetch(script, { cache: 'no-store' })).text();
  }
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(saveDir, { create: true });
  const w = await (await dir.getFileHandle('autotest-script.txt', { create: true })).createWritable();
  await w.write(txt); await w.close();
  env.PROSTREET_SCRIPT = txt.trim();
  env.PROSTREET_SCRIPT_LOG = '1';
}
const allEnv: Record<string, string> = { HOME: '/save', NFSU2_DATA: '/data', ...env, ...Object.fromEntries(q.getAll('env').map(e => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)])) };

// Save File Management (Import / Export / Reset)
async function collectFiles(dir: FileSystemDirectoryHandle, prefix = ''): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  for await (const [name, handle] of (dir as any).entries()) {
    if (handle.kind === 'file') {
      const file = await (handle as FileSystemFileHandle).getFile();
      const buf = new Uint8Array(await file.arrayBuffer());
      entries.push({ name: prefix ? `${prefix}/${name}` : name, data: buf });
    } else if (handle.kind === 'directory') {
      const subEntries = await collectFiles(handle as FileSystemDirectoryHandle, prefix ? `${prefix}/${name}` : name);
      entries.push(...subEntries);
    }
  }
  return entries;
}

async function writeOpfsFile(root: FileSystemDirectoryHandle, filePath: string, data: Uint8Array) {
  const parts = filePath.replace(/\\/g, '/').split('/').filter(Boolean);
  let d = root;
  for (const part of parts.slice(0, -1)) {
    d = await d.getDirectoryHandle(part, { create: true });
  }
  const f = await d.getFileHandle(parts[parts.length - 1], { create: true });
  const w = await f.createWritable();
  await w.write(data as any);
  await w.close();
}

async function exportSave(saveDirName: string) {
  try {
    const root = await navigator.storage.getDirectory();
    let dir: FileSystemDirectoryHandle;
    try {
      dir = await root.getDirectoryHandle(saveDirName);
    } catch {
      alert('No save directory found yet. Please create a profile in the game first!');
      return;
    }
    const files = await collectFiles(dir);
    if (files.length === 0) {
      alert('Save folder is empty. Create a save file in the game first!');
      return;
    }
    const zipBytes = zip(files, 'NFS ProStreet Save Backup');
    const blob = new Blob([zipBytes as any], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `nfs_prostreet_${saveDirName}_save.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    log(`[save] exported ${files.length} save files`);
  } catch (err) {
    alert(`Export failed: ${err}`);
  }
}

async function importSave(saveDirName: string, file: File) {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(saveDirName, { create: true });
    const buf = new Uint8Array(await file.arrayBuffer());
    if (file.name.endsWith('.zip') || (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4B)) {
      const entries = await unzip(buf);
      if (entries.length === 0) {
        alert('The ZIP file does not contain any files.');
        return;
      }
      for (const e of entries) {
        await writeOpfsFile(dir, e.name, e.data);
      }
      alert(`Imported ${entries.length} save files into ${saveDirName}! Reloading to load imported save in game...`);
      location.reload();
    } else {
      const targetPath = file.name.startsWith('ALIAS_') || file.name.startsWith('CAREER_')
        ? `NFS ProStreet/${file.name}`
        : file.name;
      await writeOpfsFile(dir, targetPath, buf);
      alert(`Imported ${file.name} successfully! Reloading to load imported save in game...`);
      location.reload();
    }
  } catch (err) {
    alert(`Import failed: ${err}`);
  }
}

async function seedTestCareerSave(saveDirName: string) {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(saveDirName, { create: true });
    
    // 1. Alias Profile (PLAYER)
    const aliasBuf = new Uint8Array(128);
    const enc = new TextEncoder();
    aliasBuf.set(enc.encode('PLAYER'), 0);
    const viewAlias = new DataView(aliasBuf.buffer);
    viewAlias.setUint32(32, 1, true); // autosave enabled
    await writeOpfsFile(dir, 'NFS ProStreet/ALIAS_PLAYER', aliasBuf);

    // 2. Career Progression (3 races complete, $40,000, 0 damage, 18,500 style points)
    const careerBuf = new Uint8Array(256);
    const viewCareer = new DataView(careerBuf.buffer);
    viewCareer.setUint32(0, 0x50534156, true); // 'PSAV'
    viewCareer.setUint32(4, 1, true);          // version
    viewCareer.setUint32(8, 40000, true);      // $40,000 prize money
    viewCareer.setUint32(12, 7, true);         // 3 events complete (Grip, Sector Shootout, Time Attack)
    viewCareer.setUint32(16, 0, true);         // 0 damage points
    viewCareer.setUint32(20, 18500, true);     // 18,500 style points
    await writeOpfsFile(dir, 'NFS ProStreet/CAREER_01', careerBuf);

    alert(`Test Career Save seeded successfully!\nProfile: PLAYER\nBank: $40,000\nEvents Completed: 3\nReloading to load career in game...`);
    location.reload();
  } catch (err) {
    alert(`Failed to seed test save: ${err}`);
  }
}

function setupSaveUI(saveDirName: string) {
  const bar = document.createElement('div');
  bar.id = 'prostreet-save-bar';
  bar.style.cssText = 'position:fixed;top:10px;right:10px;z-index:99999;display:flex;gap:6px;align-items:center;background:rgba(18,18,22,0.94);border:1px solid rgba(255,255,255,0.2);padding:6px 12px;border-radius:8px;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;font-size:12px;color:#e0e0e0;box-shadow:0 4px 16px rgba(0,0,0,0.6);backdrop-filter:blur(8px);';

  const title = document.createElement('span');
  title.style.fontWeight = 'bold';
  title.style.color = '#ff4455';
  title.textContent = '💾 Saves & Auto-Test:';

  const btnExport = document.createElement('button');
  btnExport.textContent = '⬇ Export';
  btnExport.title = 'Download save files as .zip';
  btnExport.style.cssText = 'background:#2c2d35;color:#fff;border:1px solid #555;padding:4px 7px;border-radius:4px;cursor:pointer;font-size:11px;';
  btnExport.onclick = () => exportSave(saveDirName);

  const fileInput = document.createElement('input');
  fileInput.type = 'file';
  fileInput.accept = '.zip,.bin,ALIAS_*,CAREER_*';
  fileInput.style.display = 'none';
  fileInput.onchange = async () => {
    if (fileInput.files?.[0]) {
      await importSave(saveDirName, fileInput.files[0]);
    }
  };

  const btnImport = document.createElement('button');
  btnImport.textContent = '⬆ Import';
  btnImport.title = 'Upload save file (.zip or binary)';
  btnImport.style.cssText = 'background:#2c2d35;color:#fff;border:1px solid #555;padding:4px 7px;border-radius:4px;cursor:pointer;font-size:11px;';
  btnImport.onclick = () => fileInput.click();

  const btnSeed = document.createElement('button');
  btnSeed.textContent = '🧪 Seed Save';
  btnSeed.title = 'Create a ready-to-play profile & career save in OPFS (bypasses creation dialog)';
  btnSeed.style.cssText = 'background:#1a3826;color:#78f0a0;border:1px solid #287a46;padding:4px 7px;border-radius:4px;cursor:pointer;font-size:11px;';
  btnSeed.onclick = () => seedTestCareerSave(saveDirName);

  const btnAutoAlias = document.createElement('button');
  btnAutoAlias.textContent = '📝 Auto-Fill Alias';
  btnAutoAlias.title = 'Automatically answer create save dialog, type PLAYER, and enter menu';
  btnAutoAlias.style.cssText = 'background:#203348;color:#80c8ff;border:1px solid #2d5580;padding:4px 7px;border-radius:4px;cursor:pointer;font-size:11px;';
  btnAutoAlias.onclick = () => {
    const url = new URL(location.href);
    url.searchParams.delete('env');
    url.searchParams.append('env', 'PROSTREET_GPU=1');
    url.searchParams.append('env', 'PROSTREET_SCRIPT_LOG=1');
    url.searchParams.append('env', 'PROSTREET_SCRIPT=frames=5700,key=28:20,frames=660,key=205:15,frames=170,key=28:20,frames=760,key=28:20,frames=760,key=28:20,frames=710,text=PLAYER,frames=125,key=28:20,frames=810,key=28:20,frames=1110,key=28:20,frames=360,key=28:20,frames=860,key=28:20,wait=FeMainMenu.fng:6000');
    location.href = url.toString();
  };

  const btnAutoDrive = document.createElement('button');
  btnAutoDrive.textContent = '🤖 Auto-Drive Race (AI)';
  btnAutoDrive.title = 'Let AI automatically drive the race to finish line and transition through results to Race Day Hub';
  btnAutoDrive.style.cssText = 'background:#44301a;color:#ffc870;border:1px solid #805825;padding:4px 7px;border-radius:4px;cursor:pointer;font-size:11px;';
  btnAutoDrive.onclick = () => {
    const url = new URL(location.href);
    url.searchParams.delete('env');
    url.searchParams.append('env', 'PROSTREET_GPU=1');
    url.searchParams.append('env', 'PROSTREET_SCRIPT_LOG=1');
    url.searchParams.append('env', 'PROSTREET_SCRIPT=wait=FEHubOnline.fng:8000,tap=28:!FEHubOnline.fng:3000,wait=FeEventMatchup.fng:4000,frames=120,tap=28:!FeEventMatchup.fng:3000,frames=700,ai,wait=FeEventMatchup.fng:15000,frames=120,tap=28:!FeEventMatchup.fng:3000,wait=FePostRaceRewards.fng:3000,frames=200,tap=28:!FePostRaceRewards.fng:3000,wait=FEHubOnline.fng:8000');
    location.href = url.toString();
  };

  const btnReset = document.createElement('button');
  btnReset.textContent = '🗑 Reset';
  btnReset.title = 'Wipe save and start fresh';
  btnReset.style.cssText = 'background:#3b1e22;color:#ff8888;border:1px solid #772222;padding:4px 6px;border-radius:4px;cursor:pointer;font-size:11px;';
  btnReset.onclick = async () => {
    if (confirm(`Delete all save files in "${saveDirName}"? This cannot be undone.`)) {
      const root = await navigator.storage.getDirectory();
      try {
        await root.removeEntry(saveDirName, { recursive: true });
        alert('Save directory wiped. Reloading page...');
        location.reload();
      } catch (e) {
        alert(`Reset error: ${e}`);
      }
    }
  };

  bar.append(title, btnExport, btnImport, btnSeed, btnAutoAlias, btnAutoDrive, btnReset, fileInput);
  bar.querySelectorAll('button').forEach(b => b.addEventListener('click', () => b.blur()));
  document.body.append(bar);
}
setupSaveUI(saveDir);
const p = await startProcess({
  module: mod, pool: +(q.get('pool') ?? 24),
  initialPages: q.get('pages') ? +q.get('pages')! : undefined,
  declaredPages,
  cfg: { args: ['nfsu2', ...(q.getAll('arg'))], env: allEnv, dataBase: q.get('database') ?? '/data/', manifestUrl: q.get('manifest') ?? `/data-manifest?t=${Date.now()}`, saveDir: saveDir,
         dataPreopen: q.get('preopen') ?? undefined, savePreopen: q.get('savepreopen') ?? undefined },
  onLog: (s, fd, tid) => log(`[${tid}${fd === 2 ? '!' : ''}] ${s}`),
  onNote: log,
});
// ?canvas: draw the frames the module hands over as host kind 8 (ProStreet's software frames, PROSTREET_LIVE:
// platform_web.c plat_frame) on a canvas: magic "FRM1", a sequence (odd while being written), width, height, RGBA
if (q.has('canvas')) {
  const cv = document.createElement('canvas'); cv.id = 'frame'; document.body.prepend(cv);
  const g = cv.getContext('2d')!;
  void p.registered(8).then(({ ptr }) => {
    let last = 0;
    const draw = () => {
      const h32 = new Uint32Array(p.memory.buffer, ptr, 4);
      const seq = Atomics.load(h32, 1), w = h32[2], h = h32[3];
      if (seq !== last && !(seq & 1) && w && h) {
        const px = new Uint8ClampedArray(w * h * 4);
        px.set(new Uint8Array(p.memory.buffer, ptr + 16, w * h * 4));    // ImageData can't sit on a shared buffer
        if (Atomics.load(h32, 1) === seq) {                              // not rewritten while copying
          if (cv.width !== w || cv.height !== h) { cv.width = w; cv.height = h; }
          g.putImageData(new ImageData(px, w, h), 0, 0);
          last = seq; (globalThis as any).prostreetFrames = ((globalThis as any).prostreetFrames ?? 0) + 1;
        }
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  });
}
// ?gpu: replay the GPU command stream the module registers as kind 10 (lifter/runtime/gpu_rec.h, with
// PROSTREET_GPU=1) with WebGPU on the canvas (src/psgpu/player.ts).  globalThis.prostreetShot() gives the back
// buffer as a PNG data URL, globalThis.prostreetGpu the player's counters.  ?gpu=offscreen draws without showing the
// frames: headless Chromium loses the device when a WebGPU canvas presents (browser-prostreet.mjs --gpu uses it).
if (q.has('gpu')) {
  const cv = document.createElement('canvas'); cv.id = 'frame'; cv.width = 1280; cv.height = 720; document.body.prepend(cv);
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) log('[gpu] no WebGPU adapter');
  else {
    const ai = (adapter as unknown as { info?: { vendor?: string; architecture?: string; device?: string; description?: string } }).info;
    log(`[gpu] adapter ${ai?.vendor ?? '?'}${ai?.architecture ? `/${ai.architecture}` : ''}${ai?.description ? ` ${ai.description}` : ''}` +
      `${adapter.features.has('texture-compression-bc') ? ' bc' : ' no-bc'}${adapter.features.has('timestamp-query') ? ' timestamp-query' : ''}`);
    const dev = await adapter.requestDevice({ requiredFeatures: adapter.features.has('texture-compression-bc') ? ['texture-compression-bc'] : [] });
    (globalThis as any).prostreetGpuRefs = { adapter, dev };      // held: Chrome drops a device whose adapter is collected
    const format = navigator.gpu.getPreferredCanvasFormat();
    const ctx = q.get('gpu') === 'offscreen' ? null : cv.getContext('webgpu')!;
    ctx?.configure({ device: dev, format, alphaMode: 'opaque' });
    const { Player } = await import('../psgpu/player');
    void p.registered(10).then(({ ptr }) => {
      const pl = new Player(dev, ctx, format, p.memory, ptr, log);
      (globalThis as any).prostreetGpu = pl.stats;
      (globalThis as any).prostreetShot = async () => {
        const r = await pl.readBack();
        if (!r) return null;
        const oc = new OffscreenCanvas(r.w, r.h);
        oc.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(r.px), r.w, r.h), 0, 0);
        const b = await oc.convertToBlob({ type: 'image/png' });
        return await new Promise<string>(res => { const fr = new FileReader(); fr.onload = () => res(fr.result as string); fr.readAsDataURL(b); });
      };
      let lastLog = performance.now();
      // ?perf: a small overlay with the split of each frame's page-thread cost, so a stutter can be
      // attributed (pump/encode vs uploads vs pipelines vs GPU wait) without DevTools.
      const perf = q.has('perf') && q.get('perf') !== '0' ? document.createElement('div') : null;
      if (perf) {
        perf.id = 'perf';
        perf.style.cssText = 'position:fixed;top:8px;left:8px;z-index:50;padding:7px 9px;border-radius:6px;background:rgba(0,0,0,.72);color:#9f9;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre;pointer-events:none;text-shadow:0 0 2px #000';
        document.body.append(perf);
      }
      let pt = performance.now(), pf = 0, pp = 0, pu = 0, ppi = 0, pd = 0, perfAt = 0;
      const tick = () => {
        pl.pump(); (globalThis as any).prostreetFrames = pl.stats.frames;
        const now = performance.now();
        if (perf && now - perfAt >= 500) {
          const dt = (now - pt) / 1000, s = pl.stats, df = s.frames - pf, rate = (v: number, was: number) => (v - was) / dt;
          const fps = df / dt;
          perf.textContent =
            `${fps.toFixed(1)} fps   ${df > 0 ? (1000 / fps).toFixed(1) : '--'} ms\n` +
            `pump ${df > 0 ? ((s.pumpMs - pp) / df).toFixed(2) : '--'} ms/frame (max ${s.pumpMsMax.toFixed(1)})\n` +
            `upload ${rate(s.uploadMs, pu).toFixed(2)} ms/s   pipe ${rate(s.pipeMs, ppi).toFixed(2)} ms/s\n` +
            `draws ${s.draws} (${df > 0 ? ((s.draws - pd) / df).toFixed(1) : '--'}/frame)   passes ${s.passes}\n` +
            `inFlight ${s.inFlight}/2   tex ${s.texMB} MB   errors ${s.errors}   skipped ${s.skipped}\n` +
            `game ${s.gameFrames} frames   blocked ${s.waits}x   ahead ${s.ahead}/2 (${s.aheadSamples ? (100 * s.ahead2 / s.aheadSamples).toFixed(0) : '--'}%)`;
          pt = now; pf = s.frames; pp = s.pumpMs; pu = s.uploadMs; ppi = s.pipeMs; pd = s.draws; perfAt = now;
        }
        if (now - lastLog > 30000) { lastLog = now; log(`[gpu] ${JSON.stringify({ ...pl.stats, notes: pl.stats.notes.length })}`); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
  }
}
// ... the sound: the ring of 44.1 kHz frames the module registers as kind 2 once the game plays its stream buffer
// (platform_web.c plat_audio_*), played by src/audio's AudioWorklet; the first click or key press starts it
if (q.has('canvas') || q.has('gpu')) {
  const { attachAudio } = await import('../audio/index');
  void attachAudio(p, { log }).then(audio => { (globalThis as any).prostreetAudio = () => audio.status(); });
}
// ... and the keyboard and mouse buttons into the block the module registers as kind 9 (platform_web.c
// plat_input_poll): 256 DirectInput scan codes, then 8 mouse buttons, 0x80 while held
if (q.has('canvas') || q.has('gpu')) {
  const DIK: Record<string, number> = {
    Escape: 1, Digit1: 2, Digit2: 3, Digit3: 4, Digit4: 5, Digit5: 6, Digit6: 7, Digit7: 8, Digit8: 9, Digit9: 10, Digit0: 11,
    Minus: 12, Equal: 13, Backspace: 14, Tab: 15, KeyQ: 16, KeyW: 17, KeyE: 18, KeyR: 19, KeyT: 20, KeyY: 21, KeyU: 22,
    KeyI: 23, KeyO: 24, KeyP: 25, BracketLeft: 26, BracketRight: 27, Enter: 28, ControlLeft: 29, KeyA: 30, KeyS: 31,
    KeyD: 32, KeyF: 33, KeyG: 34, KeyH: 35, KeyJ: 36, KeyK: 37, KeyL: 38, Semicolon: 39, Quote: 40, Backquote: 41,
    ShiftLeft: 42, Backslash: 43, KeyZ: 44, KeyX: 45, KeyC: 46, KeyV: 47, KeyB: 48, KeyN: 49, KeyM: 50, Comma: 51,
    Period: 52, Slash: 53, ShiftRight: 54, NumpadMultiply: 55, AltLeft: 56, Space: 57, CapsLock: 58, F1: 59, F2: 60,
    F3: 61, F4: 62, F5: 63, F6: 64, F7: 65, F8: 66, F9: 67, F10: 68, NumpadEnter: 156, ControlRight: 157, AltRight: 184,
    Home: 199, ArrowUp: 200, PageUp: 201, ArrowLeft: 203, ArrowRight: 205, End: 207, ArrowDown: 208, PageDown: 209,
    Insert: 210, Delete: 211,
  };
  void p.registered(9).then(({ ptr }) => {
    const keys = new Uint8Array(p.memory.buffer, ptr, 512);
    const u32 = new Uint32Array(p.memory.buffer, ptr, 128);
    const set = (i: number, down: boolean) => Atomics.store(keys, i, down ? 0x80 : 0);
    const postChar = (ch: number) => {
      const tail = Atomics.load(u32, 268 / 4);
      const head = Atomics.load(u32, 264 / 4);
      if (tail - head < 128) {
        keys[272 + (tail % 128)] = ch;
        Atomics.store(u32, 268 / 4, tail + 1);
      }
    };
    const keyboardHeld = new Set<number>();
    let padHeld = new Set<number>();
    const updateKey = (key: number) => set(key, keyboardHeld.has(key) || padHeld.has(key));
    const updatePad = (next: Set<number>) => {
      const previous = padHeld;
      padHeld = next;
      for (const key of previous) if (!next.has(key)) updateKey(key);
      for (const key of next) if (!previous.has(key)) updateKey(key);
    };
    addEventListener('keydown', (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      const k = DIK[e.code];
      if (k) { keyboardHeld.add(k); updateKey(k); }
      if (e.key === 'Backspace') {
        postChar(8);
      } else if (e.key === 'Enter') {
        postChar(13);
      } else if (e.key.length === 1) {
        const code = e.key.charCodeAt(0);
        if (code >= 32 && code <= 126) postChar(code);
      }
      if (k) e.preventDefault();
    });
    addEventListener('keyup', (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const k = DIK[e.code];
      if (k && keyboardHeld.delete(k)) updateKey(k);
      if (k && target?.tagName !== 'INPUT' && target?.tagName !== 'TEXTAREA') e.preventDefault();
    });
    const releaseInputs = () => {
      keyboardHeld.clear();
      padHeld.clear();
      keys.subarray(0, 264).fill(0);
    };
    addEventListener('blur', releaseInputs);
    document.addEventListener('visibilitychange', () => { if (document.hidden) releaseInputs(); });

    let raf = 0;
    let padIndex: number | undefined;
    const pollPad = () => {
      const active = !document.hidden && document.hasFocus() &&
        !document.activeElement?.matches('input, textarea, select, [contenteditable]');
      const pad = active ? allPads().find(g => g?.connected && g.mapping === 'standard') ?? null : null;
      if (pad && pad.index !== padIndex) log(`[input] controller connected: ${pad.id}`);
      padIndex = pad?.index;
      updatePad(proStreetPadKeys(pad));
      raf = requestAnimationFrame(pollPad);
    };
    raf = requestAnimationFrame(pollPad);
    void p.exited.then(() => {
      cancelAnimationFrame(raf);
      updatePad(new Set());
    });
    const cv = document.getElementById('frame');
    cv?.addEventListener('mousedown', (e: MouseEvent) => set(256 + Math.min(e.button, 7), true));
    addEventListener('mouseup', (e: MouseEvent) => set(256 + Math.min(e.button, 7), false));
    log('[input] keyboard, mouse and standard gamepads go to the game');
  });
}
// ?net=<name>: the virtual LAN (web/src/net) under that player name; the notices the app shows over the game, logged.
// Free roam's friends (app/friends.ts), for tests: NFSU2_TEST_CLAIM is the keyphrase token the hello claims with,
// front bumpers and the server's friend messages are logged ([bump], [friend]), the touched player is asked about at
// once, and with NFSU2_TEST_FRIEND=add the page asks to befriend it (or accepts) as soon as the server says it may
const autoAdd = allEnv.NFSU2_TEST_FRIEND === 'add';
// ?networker=0: the link on the page's main thread (attachNet) instead of its worker (attachNetWorker, as the app)
const net = q.has('net') ? (q.get('networker') === '0' ? attachNet : attachNetWorker)(p, {
  name: q.get('net') || 'test', log, claim: allEnv.NFSU2_TEST_CLAIM || undefined,
  onNotice: t => log(`[notice] ${t}`), onLobby: j => log(`[lobby] ${j}`),
  onBump: j => {
    log(`[bump] ${j}`);
    const m = JSON.parse(j);
    if (m.on === 1) net?.friend({ op: 'can', name: m.name });
  },
  onFriend: m => {
    log(`[friend] ${JSON.stringify(m)}`);
    if (autoAdd && ((m.op === 'can' && (m.st === 'new' || m.st === 'asks')) || m.op === 'asks')) net?.friend({ op: 'add', name: m.name });
  },
}) : null;
void net?.online.then(() => { net.friend({ op: 'list' }); });
(globalThis as any).nfsu2Net = net;
mainBurn(q, log);
const code = await p.exited;
if (net) log(`NET ${JSON.stringify(net.stats())}`);
log(`EXIT ${code}`); document.title = 'DONE';
