// Test page with the WebGPU renderer: runs the game (?wasm=/game.wasm) through
// the real host and draws it on a canvas.  Same parameters as hostcheck.ts,
// plus:
//   w, h        canvas size in device pixels (default 1280x720); the game's
//               "native" display row follows it
//   artifacts   URL prefix for frame dumps (PUT), e.g. /artifacts/ when the
//               server runs with --artifacts <dir>
//   dumpscale   scale of the dump PNGs (0.6 of 1800x1098 = the Mac references' 1080x658)
//   trace       log every record of these guest frames (comma list), or "dumps" for every dumped frame
//   shaders     log the WGSL of every registered shader module
//   dumptex     with every dump also write these texture ids (comma list)
//   watchtex    log every create / upload / free of these texture ids
//   resizeat    <seconds>:<w>x<h>: resize the canvas then (tests the device reset that follows)
//   gputime     measure GPU time per frame with timestamp queries (in the stats)
//   bc=0        unpack the DXT textures on the CPU, as on a GPU without texture-compression-bc
//   astc=0      with bc=0 (or no BC): unpack DXT1 too, rather than rewrite it as ASTC where the GPU has that
//   cssscale=0  at a render scale below 1, composite the picture over the canvas instead of CSS stretching the canvas
//   direct=0|1  draw the frame straight into the canvas texture when the sizes match (default: not in Firefox)
//   poke=0|1    while a frame waits for the GPU, poll it with empty submits (default: in Firefox)
//   gpuburn     <iterations>: busy GPU work in every frame, a slower GPU (RendererOptions.gpuBurn)
//   inflight    most frames the GPU may have queued (RendererOptions.maxInFlight, default 2)
//   summary     seconds between the renderer's summary lines in the log (default 60)
//   detachat    <seconds>: detach the renderer then (the game drops to the null
//               renderer at its next present), and try to attach a second one
//   net         attach the virtual LAN under this player name (free roam, LAN play: web/src/net)
//   networker=0 with net: its link on the page's main thread instead of its worker (net/remote.ts, as the app)
//   mainburn    <ms>[:<every ms>]: the main thread busy that long every 16 ms (or every <every ms>: test/burn.ts)
//   bench      the perf benchmark (web/tools/bench.mjs): renderer distributions
//               between the script's "log race_loaded" and "log drive_end"
//               lines, printed as one "[bench] renderer {json}" line, and the race load
//               time (the loading screen to the race)
// When the game exits the title becomes DONE (web/tools/run-page.mjs waits for it).
import { startProcess } from '../host/process';
import { readWasmHeaderPages, wasmImportedMemoryPages } from '../host/wasm-mem';
import { attachRenderer, type Renderer } from '../gpu/index';
import { attachNet } from '../net/index';
import { attachNetWorker } from '../net/remote';
import { mainBurn } from './burn';
const q = new URLSearchParams(location.search);
const log = (s: string) => console.log(s);
const W = +(q.get('w') ?? innerWidth * devicePixelRatio), H = +(q.get('h') ?? innerHeight * devicePixelRatio);
document.documentElement.style.cssText = 'width:100%;height:100%;background:#000';
document.body.style.cssText = 'margin:0;width:100%;height:100%;background:#000;overflow:hidden';
const canvas = document.createElement('canvas');
canvas.width = Math.max(1, Math.floor(W));
canvas.height = Math.max(1, Math.floor(H));
canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;display:block;background:#000';
document.body.append(canvas);
const overlay = document.createElement('div');
overlay.style.cssText = 'position:fixed;inset:0;z-index:30;display:flex;align-items:center;justify-content:center;padding:24px;background:radial-gradient(circle at top,#18202c,#07090d 70%);color:#eef2f7;font:14px/1.5 system-ui,-apple-system,sans-serif';
const card = document.createElement('div');
card.style.cssText = 'max-width:460px;width:100%;padding:24px;border-radius:14px;background:rgba(16,21,29,0.92);border:1px solid rgba(255,255,255,0.14);box-shadow:0 20px 60px rgba(0,0,0,0.6)';
const ovTitle = document.createElement('h2');
ovTitle.style.cssText = 'margin:0 0 8px;font:600 18px/1.3 system-ui,-apple-system,sans-serif;color:#fff';
const ovBody = document.createElement('p');
ovBody.style.cssText = 'margin:0;color:#b8c4d4;white-space:pre-line';
const ovActions = document.createElement('div');
ovActions.style.cssText = 'margin-top:16px;display:none;gap:10px;flex-wrap:wrap';
const backLink = document.createElement('a');
backLink.href = '/welcome.html';
backLink.textContent = 'Back to Launcher';
backLink.style.cssText = 'padding:8px 14px;border-radius:8px;background:#ff5a1f;color:#fff;text-decoration:none;font-weight:600';
const reloadBtn = document.createElement('button');
reloadBtn.type = 'button';
reloadBtn.textContent = 'Reload';
reloadBtn.style.cssText = 'padding:8px 14px;border-radius:8px;background:rgba(255,255,255,0.1);color:#fff;border:1px solid rgba(255,255,255,0.2);font-weight:600;cursor:pointer';
reloadBtn.onclick = () => location.reload();
ovActions.append(backLink, reloadBtn);
card.append(ovTitle, ovBody, ovActions);
overlay.append(card);
document.body.append(overlay);
const setOverlayStatus = (title: string, detail: string) => {
  ovTitle.textContent = title;
  ovBody.textContent = detail;
};
const showOverlayError = (title: string, detail: string): never => {
  overlay.style.display = 'flex';
  card.style.borderColor = 'rgba(255,95,86,0.55)';
  ovTitle.style.color = '#ff8a80';
  ovTitle.textContent = title;
  ovBody.textContent = detail;
  ovActions.style.display = 'flex';
  log(`[preflight] ${title}: ${detail}`);
  document.title = 'ERROR';
  throw new Error(`${title}: ${detail}`);
};
const hideOverlay = () => { overlay.style.display = 'none'; };
setOverlayStatus('Checking browser support...', 'Verifying WebGPU, SharedArrayBuffer, and storage.');
if (!globalThis.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined') {
  showOverlayError(
    'SharedArrayBuffer unavailable',
    'Cross-origin isolation (COOP/COEP) is required for WebAssembly threads.\nTry reloading the page or opening this site in Chrome, Edge, or Firefox.'
  );
}
if (!navigator.gpu) {
  showOverlayError(
    'WebGPU is not supported in this browser',
    'Please use Chrome 113+, Edge 113+, or Firefox with WebGPU enabled.\nOn macOS, Safari may not support all required WebGPU features — Chrome or Edge is recommended.'
  );
}
const preflightAdapter = await navigator.gpu.requestAdapter().catch(() => null);
if (!preflightAdapter) {
  showOverlayError(
    'No compatible WebGPU GPU adapter found',
    'Hardware acceleration or WebGPU may be disabled in your browser settings.'
  );
}
if (!navigator.storage?.getDirectory) {
  showOverlayError(
    'Origin Private File System (OPFS) unavailable',
    'Game saves and cached assets require OPFS. Avoid private/incognito mode or enable site storage.'
  );
}
setOverlayStatus('Loading Need for Speed: ProStreet...', 'Downloading and compiling WebAssembly module...');
if (q.get('fullscreen') === '1') {
  const enterFs = () => { if (!document.fullscreenElement) void canvas.requestFullscreen?.().catch(() => {}); };
  canvas.addEventListener('click', enterFs, { once: true });
}
const fit = () => {
  const dpr = devicePixelRatio || 1;
  const w = Math.max(1, Math.floor(innerWidth * dpr));
  const h = Math.max(1, Math.floor(innerHeight * dpr));
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
};
addEventListener('resize', fit);
document.addEventListener('fullscreenchange', fit);
const t0 = performance.now();
const wasmUrl = q.get('wasm') ?? '/game.wasm';
const resp = await fetch(wasmUrl, { cache: 'no-cache' });
if (!resp.ok) showOverlayError('Failed to download game', `HTTP ${resp.status} ${resp.statusText} (${wasmUrl})`);
const totalBytes = Number(resp.headers.get('content-length') ?? 0);
let loadedBytes = 0;
let lastDlUi = 0;
const trackedBody = resp.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
  transform(chunk, controller) {
    loadedBytes += chunk.byteLength;
    const now = performance.now();
    if (now - lastDlUi > 120) {
      lastDlUi = now;
      const mb = (loadedBytes / 1048576).toFixed(1);
      const msg = totalBytes > 0
        ? `Downloading WebAssembly (${mb} / ${(totalBytes / 1048576).toFixed(1)} MB · ${Math.min(99, Math.round(loadedBytes * 100 / totalBytes))}%)...`
        : `Downloading WebAssembly (${mb} MB)...`;
      setOverlayStatus('Loading Need for Speed: ProStreet...', msg);
    }
    controller.enqueue(chunk);
  },
}));
let mod: WebAssembly.Module;
let declaredPages: number | undefined;
const ct = resp.headers.get('content-type') ?? '';
try {
  if (trackedBody && ct.toLowerCase().includes('application/wasm')) {
    const [s1, s2] = trackedBody.tee();
    const [compiled, pages] = await Promise.all([
      WebAssembly.compileStreaming(new Response(s1, { status: resp.status, statusText: resp.statusText, headers: resp.headers })),
      readWasmHeaderPages(s2),
    ]);
    mod = compiled;
    if (pages !== null) declaredPages = pages;
  } else {
    const buf = new Uint8Array(await (trackedBody ? new Response(trackedBody) : resp).arrayBuffer());
    setOverlayStatus('Loading Need for Speed: ProStreet...', 'Compiling WebAssembly module...');
    declaredPages = wasmImportedMemoryPages(buf) ?? undefined;
    mod = await WebAssembly.compile(buf);
  }
} catch (err) {
  showOverlayError('Failed to load WebAssembly module', String(err));
  throw err;
}
log(`compiled in ${(performance.now() - t0).toFixed(0)} ms`);
setOverlayStatus('Starting game engine...', 'Initializing worker threads and virtual filesystem...');
const saveDir = q.get('save') ?? 'save-play';
if (q.has('fresh')) {
  const root = await navigator.storage.getDirectory();
  for await (const [name] of root.entries()) if (name === saveDir) await root.removeEntry(name, { recursive: true });
}
async function preload(url: string, name: string) {
  const txt = await (await fetch(url, { cache: 'no-store' })).text();
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle(saveDir, { create: true });
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await w.write(txt); await w.close();
}
const env: Record<string, string> = { NFSU2_RENDERER: 'webgpu', NFSU2_WIDTH: String(W), NFSU2_HEIGHT: String(H) };
if (q.get('reg')) { await preload(q.get('reg')!, 'registry.txt'); env.NFSU2_REGFILE = '/save/registry.txt'; }
if (q.get('script')) { await preload(q.get('script')!, 'autotest-script.txt'); env.NFSU2_INPUT_SCRIPT = '/save/autotest-script.txt'; }
for (const e of q.getAll('env')) env[e.slice(0, e.indexOf('='))] = e.slice(e.indexOf('=') + 1);
const bench = q.has('bench');
let loadT0 = 0;
let lastErr = '';
let guestExitedCleanly = false;
let r: Renderer | null = null;
const p = await startProcess({
  module: mod, pool: +(q.get('pool') ?? 24), poolStart: q.get('poolstart') ? +q.get('poolstart')! : undefined,
  initialPages: q.get('pages') ? +q.get('pages')! : undefined, declaredPages,
  cfg: {
    args: ['nfsu2', ...q.getAll('arg')],
    env: { HOME: '/save', NFSU2_DATA: '/data', ...env },
    dataBase: q.get('database') ?? q.get('dataBase') ?? '/data/',
    manifestUrl: q.get('manifest') ?? '/data-manifest',
    saveDir,
    dataPreopen: q.get('preopen') ?? undefined,
    savePreopen: q.get('savepreopen') ?? undefined,
  },
  onNote: log,
  onLog: (s, fd, tid) => {
    log(`[${tid}${fd === 2 ? '!' : ''}] ${s}`);
    if (s.includes('*** guest _exit(0)')) guestExitedCleanly = true;
    if (fd === 2 && s.trim()) lastErr = s.trim();
    if (bench && s.includes('tapuntil PC_Loading.fng satisfied')) loadT0 = performance.now();
    if (bench && s.includes(' LOG race_loaded') && loadT0) log(`[bench] race load ${(performance.now() - loadT0).toFixed(0)} ms`);
    if (bench && r && s.includes(' LOG race_loaded')) r.window(true);
    if (bench && r && s.includes(' LOG drive_end')) log(`[bench] renderer ${JSON.stringify(r.window(true))}`);
  },
});
// ?networker=0: the link on the page's main thread (attachNet) instead of its worker (attachNetWorker, as the app)
let coopHud: HTMLDivElement | null = null;
let coopRoom = '', coopPeers: { name: string; car?: string }[] = [], allPeers: { name: string; self: boolean }[] = [], coopStatus = 'Connecting...';
const renderCoopHud = () => {
  if (!coopHud) return;
  if (coopRoom) {
    const list = coopPeers.length ? coopPeers.map(x => `${x.name}${x.car ? ` (${x.car})` : ''}`).join(', ') : 'Waiting...';
    coopHud.textContent = `${coopStatus} · ${coopRoom} · ${list}`;
  } else {
    const others = allPeers.filter(x => !x.self).map(x => x.name);
    coopHud.textContent = others.length ? `${coopStatus} · Online (${others.length + 1}): ${others.join(', ')}` : `${coopStatus} · Solo`;
  }
};
if (q.has('net')) {
  coopHud = document.createElement('div');
  coopHud.style.cssText = 'position:fixed;top:10px;right:12px;z-index:20;padding:6px 12px;font:600 12px/1.3 system-ui,sans-serif;color:#eef2f7;background:rgba(10,13,18,0.72);border:1px solid rgba(255,255,255,0.16);border-radius:999px;pointer-events:none;backdrop-filter:blur(6px)';
  document.body.append(coopHud);
  renderCoopHud();
}
const net = q.has('net') ? (q.get('networker') === '0' ? attachNet : attachNetWorker)(p, {
  name: q.get('net') || 'player',
  log,
  onPeers: (peers) => { allPeers = peers; const self = peers.find(x => x.self); coopStatus = self ? `Co-op ${self.vip}` : 'Co-op Online'; renderCoopHud(); },
  onLobby: (json) => { try { const m = JSON.parse(json); if (m.t === 'join_event') coopRoom = m.room || ''; else if (m.t === 'leave_event') coopRoom = ''; renderCoopHud(); } catch {} },
  onCoop: (json) => { try { const m = JSON.parse(json); if (m.t === 'room_peers') { coopRoom = m.room || ''; coopPeers = Array.isArray(m.peers) ? m.peers : []; renderCoopHud(); } } catch {} },
}) : null;
(globalThis as any).nfsu2Net = net;
mainBurn(q, log);
// Audio: ring registered as host kind 2; first click/key starts AudioContext.
if (q.get('mute') !== '1') {
  const { attachAudio } = await import('../audio/index');
  void attachAudio(p, { log }).then(audio => {
    (globalThis as any).prostreetAudio = () => audio.status();
    const ctx = audio.context;
    if (ctx && ctx.state !== 'running') {
      const pill = document.createElement('button');
      pill.type = 'button';
      pill.textContent = 'Click to enable audio';
      pill.style.cssText = 'position:fixed;bottom:14px;left:14px;z-index:25;padding:7px 12px;border-radius:999px;border:1px solid rgba(255,255,255,0.2);background:rgba(10,13,18,0.78);color:#eef2f7;font:600 12px/1.3 system-ui,sans-serif;cursor:pointer;backdrop-filter:blur(6px)';
      pill.onclick = () => { void audio.resume(); };
      document.body.append(pill);
      const sync = () => { if (ctx.state === 'running') { pill.remove(); ctx.removeEventListener('statechange', sync); } };
      ctx.addEventListener('statechange', sync);
    }
  }).catch(x => log(`audio: ${x}`));
} else {
  log('[audio] muted via launch settings');
}
// Input: host kind 9, DirectInput scan codes + mouse buttons.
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
  let memBuf = p.memory.buffer;
  let keys = new Uint8Array(memBuf, ptr, 512);
  let u32 = new Uint32Array(memBuf, ptr, 128);
  const views = () => {
    if (p.memory.buffer !== memBuf) {
      memBuf = p.memory.buffer;
      keys = new Uint8Array(memBuf, ptr, 512);
      u32 = new Uint32Array(memBuf, ptr, 128);
    }
  };
  const set = (i: number, down: boolean) => { views(); Atomics.store(keys, i, down ? 0x80 : 0); };
  const postChar = (ch: number) => {
    views();
    const tail = Atomics.load(u32, 268 / 4); const head = Atomics.load(u32, 264 / 4);
    if (tail - head < 128) { keys[272 + (tail % 128)] = ch; Atomics.store(u32, 268 / 4, tail + 1); }
  };
  let keyMap: Record<string, string> = {};
  try {
    const raw = localStorage.getItem('ps_controls');
    if (raw) {
      const parsed = JSON.parse(raw) as Record<string, { code?: string; def?: string } | string>;
      for (const v of Object.values(parsed)) {
        if (typeof v === 'object' && v && v.code && v.def && v.code !== v.def) keyMap[v.code] = v.def;
      }
    }
  } catch {}
  const kbDown = new Set<number>();
  const padDown = new Set<number>();
  const syncKey = (i: number) => set(i, kbDown.has(i) || padDown.has(i));
  const dikOf = (code: string) => DIK[keyMap[code] ?? code] ?? 0;
  addEventListener('keydown', (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    const k = dikOf(e.code);
    if (k) { kbDown.add(k); syncKey(k); }
    if (e.key === 'Backspace') postChar(8);
    else if (e.key === 'Enter') postChar(13);
    else if (e.key.length === 1) { const code = e.key.charCodeAt(0); if (code >= 32 && code <= 126) postChar(code); }
    if (k) e.preventDefault();
  });
  addEventListener('keyup', (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
    const k = dikOf(e.code); if (k) { kbDown.delete(k); syncKey(k); e.preventDefault(); }
  });
  addEventListener('blur', () => { kbDown.clear(); padDown.clear(); views(); keys.subarray(0, 264).fill(0); });
  canvas.addEventListener('mousedown', (e: MouseEvent) => set(256 + Math.min(e.button, 7), true));
  addEventListener('mouseup', (e: MouseEvent) => set(256 + Math.min(e.button, 7), false));
  const nextPad = new Set<number>();
  const pollGamepads = () => {
    nextPad.clear();
    const pads = navigator.getGamepads?.();
    if (pads) {
      for (const gp of pads) {
        if (!gp || !gp.connected) continue;
        const btn = (i: number, th = 0.25) => (gp.buttons[i]?.pressed || (gp.buttons[i]?.value ?? 0) > th);
        const ax = (i: number) => gp.axes[i] ?? 0;
        const want = (code: string, active: boolean) => {
          if (!active) return;
          const k = dikOf(code);
          if (k) nextPad.add(k);
        };
        want('ArrowLeft', ax(0) < -0.25 || btn(14));
        want('ArrowRight', ax(0) > 0.25 || btn(15));
        want('ArrowUp', btn(7, 0.15) || ax(1) < -0.35 || btn(12));
        want('ArrowDown', btn(6, 0.15) || ax(1) > 0.35 || btn(13));
        want('Enter', btn(0));
        want('Space', btn(1));
        want('ShiftLeft', btn(2) || btn(3) || btn(4));
        want('Escape', btn(8) || btn(9));
        break;
      }
    }
    for (const k of padDown) if (!nextPad.has(k)) { padDown.delete(k); syncKey(k); }
    for (const k of nextPad) if (!padDown.has(k)) { padDown.add(k); syncKey(k); }
    requestAnimationFrame(pollGamepads);
  };
  addEventListener('gamepadconnected', e => log(`[input] gamepad connected: ${(e as GamepadEvent).gamepad.id}`));
  addEventListener('gamepaddisconnected', e => log(`[input] gamepad disconnected: ${(e as GamepadEvent).gamepad.id}`));
  requestAnimationFrame(pollGamepads);
  log('[input] keyboard, gamepad, text typing and mouse buttons go to the game');
}).catch(x => log(`input: ${x}`));
const usePsGpu = q.has('gpu') || env.PROSTREET_GPU === '1';
let psStatsTimer: ReturnType<typeof setInterval> | null = null;
if (usePsGpu) {
  const adapter = preflightAdapter;
  if (!adapter) {
    log('[gpu] no WebGPU adapter');
  } else {
    const ai = (adapter as unknown as { info?: { vendor?: string; architecture?: string; device?: string; description?: string } }).info;
    log(`[gpu] adapter ${ai?.vendor ?? '?'}${ai?.architecture ? `/${ai.architecture}` : ''}${ai?.description ? ` ${ai.description}` : ''}` +
      `${adapter.features.has('texture-compression-bc') ? ' bc' : ' no-bc'}${adapter.features.has('timestamp-query') ? ' timestamp-query' : ''}`);
    const dev = await adapter.requestDevice({
      requiredFeatures: adapter.features.has('texture-compression-bc') ? ['texture-compression-bc'] : [],
    });
    void dev.lost.then(info => {
      showOverlayError('WebGPU device lost', `${info.message || info.reason || 'GPU reset'}\nReload the page to resume.`);
    });
    (globalThis as any).prostreetGpuRefs = { adapter, dev };
    const format = navigator.gpu.getPreferredCanvasFormat();
    const ctx = q.get('gpu') === 'offscreen' ? null : canvas.getContext('webgpu')!;
    ctx?.configure({ device: dev, format, alphaMode: 'opaque' });
    const { Player } = await import('../psgpu/player');
    void p.registered(10).then(({ ptr }) => {
      const pl = new Player(dev, ctx, format, p.memory, ptr, log);
      (globalThis as any).prostreetGpu = pl.stats;
      (globalThis as any).prostreetShot = async () => {
        const res = await pl.readBack();
        if (!res) return null;
        const oc = new OffscreenCanvas(res.w, res.h);
        oc.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(res.px), res.w, res.h), 0, 0);
        const b = await oc.convertToBlob({ type: 'image/png' });
        return await new Promise<string>(resolve => {
          const fr = new FileReader();
          fr.onload = () => resolve(fr.result as string);
          fr.readAsDataURL(b);
        });
      };
      let pumpScheduled = false;
      const pumpCh = new MessageChannel();
      pumpCh.port1.onmessage = () => {
        pumpScheduled = false;
        pl.pump(12);
        (globalThis as any).prostreetFrames = pl.stats.frames;
        if (pl.hasPending()) schedulePump();
      };
      const schedulePump = () => {
        if (pumpScheduled) return;
        pumpScheduled = true;
        pumpCh.port2.postMessage(null);
      };
      pl.onWorkDone = () => { if (pl.hasPending()) schedulePump(); };
      // ?perf: the split of each frame's page-thread cost, so a stutter can be attributed (pump/encode vs
      // texture uploads vs pipeline creation vs waiting on the GPU) without opening DevTools.
      const perf = q.has('perf') && q.get('perf') !== '0' ? document.createElement('div') : null;
      if (perf) {
        perf.id = 'perf';
        perf.style.cssText = 'position:fixed;top:8px;left:8px;z-index:50;padding:7px 9px;border-radius:6px;background:rgba(0,0,0,.72);color:#9f9;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;white-space:pre;pointer-events:none;text-shadow:0 0 2px #000';
        document.body.append(perf);
      }
      let pt = performance.now(), pf = 0, pp = 0, pu = 0, ppi = 0, pd = 0, perfAt = performance.now();
      const tick = () => {
        pl.pump(12);
        (globalThis as any).prostreetFrames = pl.stats.frames;
        if (pl.stats.frames > 0) hideOverlay();
        if (pl.hasPending()) schedulePump();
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
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      hideOverlay();
      psStatsTimer = setInterval(() => {
        log(`[gpu] ${JSON.stringify({ ...pl.stats, notes: pl.stats.notes.length })}`);
      }, 30000);
    });
  }
} else {
  try {
    const trace = q.get('trace');
    r = await attachRenderer(p, canvas, { artifacts: q.get('artifacts') ?? undefined, dumpScale: q.get('dumpscale') ? +q.get('dumpscale')! : undefined, log,
      trace: trace === 'dumps' ? 'dumps' : trace ? trace.split(',').map(Number) : undefined, logShaders: q.has('shaders'),
      dumpTex: q.get('dumptex') ? q.get('dumptex')!.split(',').map(Number) : undefined,
      watchTex: q.get('watchtex') ? q.get('watchtex')!.split(',').map(Number) : undefined, gpuTiming: q.has('gputime'),
      direct: q.has('direct') ? q.get('direct') !== '0' : undefined, cssScale: q.get('cssscale') !== '0', noBC: q.get('bc') === '0', noASTC: q.get('astc') === '0', poke: q.has('poke') ? q.get('poke') !== '0' : undefined,
      gpuBurn: +(q.get('gpuburn') ?? 0), maxInFlight: q.get('inflight') ? +q.get('inflight')! : undefined,
      summaryMs: q.get('summary') ? +q.get('summary')! * 1000 : undefined, pixelated: q.get('pixelated') === '1',
      pixelatedDump: q.get('pixelated') === 'dump', aniso: q.get('aniso') === '1', anisoDump: q.get('aniso') === 'dump' });
    hideOverlay();
  } catch (x) { showOverlayError('WebGPU renderer failed to start', String(x)); }
}
const rz = /^(\d+(?:\.\d+)?):(\d+)x(\d+)$/.exec(q.get('resizeat') ?? '');
if (rz) setTimeout(() => {
  canvas.width = +rz[2]; canvas.height = +rz[3];
  canvas.style.width = `${+rz[2] / devicePixelRatio}px`; canvas.style.height = `${+rz[3] / devicePixelRatio}px`;
  removeEventListener('resize', fit);
  document.removeEventListener('fullscreenchange', fit);
  log(`[play] canvas resized to ${rz[2]}x${rz[3]}`);
}, +rz[1] * 1000);
const da = +(q.get('detachat') ?? 0);
if (da > 0) setTimeout(async () => {
  if (!r) return;
  const before = r.stats().frames;
  log(`[play] detach at ${((performance.now() - t0) / 1000).toFixed(1)} s after ${before} frames`);
  r.detach(); r = null;
  // one renderer per control block: a second attach is refused
  try { await attachRenderer(p, canvas, { log }); log('[play] second attach: accepted (unexpected)'); }
  catch (x) { log(`[play] second attach refused: ${(x as Error).message}`); }
}, da * 1000);
const statTimer = setInterval(() => {
  if (!r) return;
  const s = r.stats();
  log(`[gpu] ${s.frames} frames, last ${s.drawsLast} draws ${s.passesLast} passes ${s.encodeMsLast.toFixed(2)} ms, avg encode ${s.encodeMsAvg.toFixed(2)} ms${s.gpuMsAvg ? `, GPU ${s.gpuMsAvg.toFixed(2)} ms avg ${s.gpuMsMax.toFixed(2)} max` : ''}, rAF ${s.rafHz.toFixed(1)} Hz, ${s.pipelines} pipelines, ${s.errors} errors, ${s.slotWaits} slot waits (longest ${s.slotWaitMsMax.toFixed(0)} ms), ${s.pokes} pokes, ${s.unshown} unshown`);
}, 10000);
const code = await p.exited;
clearInterval(statTimer);
if (psStatsTimer) clearInterval(psStatsTimer);
if (r) { await r.flush(); const s = r.stats(); log(`[gpu] final: ${JSON.stringify(s)}`); }
if (net) log(`NET ${JSON.stringify(net.stats())}`);
log(`EXIT ${code}`);
if (code === 0 || guestExitedCleanly) {
  document.title = 'DONE';
  if (!q.has('script') && !bench && !q.has('noredirect')) {
    setOverlayStatus('Returning to launcher...', 'Game exited cleanly.');
    overlay.style.display = 'flex';
    location.replace('/welcome.html');
  }
} else {
  showOverlayError(
    `Game exited with code ${code}`,
    lastErr || 'The game process stopped unexpectedly. Check the browser console for details.'
  );
  document.title = 'DONE';
}
