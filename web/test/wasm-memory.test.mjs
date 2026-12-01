import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { outputFiles } = await esbuild.build({
  stdin: {
    contents: `export { wasmImportedMemoryPages, readWasmHeaderPages } from './web/src/host/wasm-mem.ts';`,
    resolveDir: ROOT,
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  write: false,
});
const mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const { wasmImportedMemoryPages, readWasmHeaderPages } = mod;

function uleb(n) {
  const out = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n !== 0) b |= 0x80;
    out.push(b);
  } while (n !== 0);
  return out;
}

function makeWasmWithMemoryImport(minPages, maxPages, extraImports = true) {
  const str = (s) => {
    const bytes = [...Buffer.from(s, 'utf8')];
    return [...uleb(bytes.length), ...bytes];
  };
  const imports = [];
  let count = 0;
  if (extraImports) {
    // func import
    imports.push(...str('wasi'), ...str('proc_exit'), 0x00, ...uleb(0));
    // global import
    imports.push(...str('env'), ...str('__stack_pointer'), 0x03, 0x7f, 0x01);
    count += 2;
  }
  const flags = maxPages != null ? 0x03 : 0x00;
  imports.push(...str('env'), ...str('memory'), 0x02, flags, ...uleb(minPages));
  if (maxPages != null) imports.push(...uleb(maxPages));
  count += 1;

  const importBody = [...uleb(count), ...imports];
  const typeSection = [1, 1, 0];
  const importSection = [2, ...uleb(importBody.length), ...importBody];
  return new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, ...typeSection, ...importSection]);
}

test('wasmImportedMemoryPages parses shared memory limits after prior imports', () => {
  const bytes = makeWasmWithMemoryImport(33140, 65536, true);
  assert.equal(wasmImportedMemoryPages(bytes), 33140);
});

test('wasmImportedMemoryPages parses unshared memory without max limit', () => {
  const bytes = makeWasmWithMemoryImport(16384, null, false);
  assert.equal(wasmImportedMemoryPages(bytes), 16384);
});

test('wasmImportedMemoryPages returns null for invalid or truncated modules', () => {
  assert.equal(wasmImportedMemoryPages(new Uint8Array([1, 2, 3, 4])), null);
  const bytes = makeWasmWithMemoryImport(33140, 65536, true);
  assert.equal(wasmImportedMemoryPages(bytes.subarray(0, bytes.length - 1)), null);
});

test('readWasmHeaderPages reads only enough chunks to extract initial pages', async () => {
  const bytes = makeWasmWithMemoryImport(33140, 65536, true);
  const full = new Uint8Array(bytes.length + 131072);
  full.set(bytes, 0);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(full.subarray(0, 12));
      controller.enqueue(full.subarray(12, bytes.length + 10));
      controller.enqueue(full.subarray(bytes.length + 10));
      controller.close();
    },
  });
  assert.equal(await readWasmHeaderPages(stream), 33140);
});

test('wasmImportedMemoryPages matches local out/wasm/prostreet.wasm if built', () => {
  const p = path.join(ROOT, 'out/wasm/prostreet.wasm');
  if (!fs.existsSync(p)) return;
  const fd = fs.openSync(p, 'r');
  try {
    const buf = Buffer.alloc(8192);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const pages = wasmImportedMemoryPages(new Uint8Array(buf.subarray(0, n)));
    assert.ok(typeof pages === 'number' && pages >= 33139);
  } finally {
    fs.closeSync(fd);
  }
});
