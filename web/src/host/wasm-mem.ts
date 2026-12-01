// Extract the declared initial page count of an imported WebAssembly.Memory
// from the module's Import Section (section id 2), so the host always allocates
// at least the module's actual minimum without relying on hardcoded defaults.

function readLeb(buf: Uint8Array, pos: number): [number, number] | null {
  let val = 0;
  let shift = 0;
  while (pos < buf.length && shift <= 28) {
    const b = buf[pos++];
    val |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [val >>> 0, pos];
    shift += 7;
  }
  return null;
}

function skipLimits(buf: Uint8Array, pos: number): [number, number] | null {
  if (pos >= buf.length) return null;
  const flags = buf[pos++];
  const minR = readLeb(buf, pos);
  if (!minR) return null;
  const [min, afterMin] = minR;
  if ((flags & 1) === 0) return [min, afterMin];
  const maxR = readLeb(buf, afterMin);
  if (!maxR) return null;
  return [min, maxR[1]];
}

/**
 * Parse a WebAssembly binary header/prefix and return the declared initial
 * pages for the first imported memory (`kind === 2`), or `null` if the import
 * section is missing, incomplete, or has no memory import.
 */
export function wasmImportedMemoryPages(buf: Uint8Array): number | null {
  if (buf.length < 8) return null;
  if (
    buf[0] !== 0x00 || buf[1] !== 0x61 || buf[2] !== 0x73 || buf[3] !== 0x6d ||
    buf[4] !== 0x01 || buf[5] !== 0x00 || buf[6] !== 0x00 || buf[7] !== 0x00
  ) {
    return null;
  }
  let pos = 8;
  while (pos < buf.length) {
    const secId = buf[pos++];
    const szR = readLeb(buf, pos);
    if (!szR) return null;
    const [secSize, secStart] = szR;
    if (secId === 2) {
      if (secStart + secSize > buf.length) return null;
      const cntR = readLeb(buf, secStart);
      if (!cntR) return null;
      let [cnt, p] = cntR;
      const secEnd = secStart + secSize;
      for (let i = 0; i < cnt && p < secEnd; i++) {
        const mlR = readLeb(buf, p);
        if (!mlR) return null;
        p = mlR[1] + mlR[0];
        const nlR = readLeb(buf, p);
        if (!nlR) return null;
        p = nlR[1] + nlR[0];
        if (p >= secEnd) return null;
        const kind = buf[p++];
        if (kind === 0) {
          const tR = readLeb(buf, p);
          if (!tR) return null;
          p = tR[1];
        } else if (kind === 1) {
          if (p >= secEnd) return null;
          p++; // elemtype
          const lim = skipLimits(buf, p);
          if (!lim) return null;
          p = lim[1];
        } else if (kind === 2) {
          const lim = skipLimits(buf, p);
          return lim ? lim[0] : null;
        } else if (kind === 3) {
          p += 2; // valtype + mutability
        } else {
          return null;
        }
      }
      return null;
    }
    if (secId > 2) return null;
    pos = secStart + secSize;
  }
  return null;
}

/**
 * Read just enough chunks (up to 64 KiB) from a teed WASM stream to parse the
 * imported memory's initial page count, then cancel the reader immediately.
 */
export async function readWasmHeaderPages(stream: ReadableStream<Uint8Array>): Promise<number | null> {
  const MAX_HEADER = 65536;
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAX_HEADER) {
      const { value, done } = await reader.read();
      if (done || !value) break;
      chunks.push(value);
      total += value.byteLength;
      const merged = chunks.length === 1 ? chunks[0] : concatChunks(chunks, total);
      const pages = wasmImportedMemoryPages(merged);
      if (pages !== null) return pages;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return null;
}

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}
