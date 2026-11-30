interface Env {
  GAME_BUCKET?: R2Bucket;
  R2_BUCKET?: R2Bucket;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const bucket = context.env.GAME_BUCKET || context.env.R2_BUCKET;
  if (!bucket) {
    return new Response('R2 bucket binding not configured', { status: 500 });
  }

  const url = new URL(context.request.url);
  const rawPath = context.params.path;
  const path = Array.isArray(rawPath) ? rawPath.join('/') : (rawPath as string || '');
  
  // Look under game/ or artifacts/
  const candidates = [path, `game/${path}`, `artifacts/${path}`];
  const BLOCK = 1048576; // 1 MiB

  // Parse block chunking (?b=block_index&n=block_count)
  const b = url.searchParams.get('b');
  const n = url.searchParams.get('n');

  let range: any = undefined;
  if (b !== null) {
    const bi = parseInt(b, 10);
    const count = n !== null ? parseInt(n, 10) : 1;
    range = { offset: bi * BLOCK, length: count * BLOCK };
  } else if (context.request.headers.has('range')) {
    const rHeader = context.request.headers.get('range')!;
    const m = /^bytes=(\d+)-(\d*)$/.exec(rHeader);
    if (m) {
      const start = parseInt(m[1], 10);
      const end = m[2] ? parseInt(m[2], 10) : undefined;
      range = { offset: start, length: end !== undefined ? end - start + 1 : undefined };
    }
  }

  for (const key of candidates) {
    try {
      const obj = await bucket.get(key, { range });
      if (obj) {
        const headers = new Headers();
        obj.writeHttpMetadata(headers);
        headers.set('etag', obj.httpEtag);
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        headers.set('Cross-Origin-Resource-Policy', 'same-origin');
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
        headers.set('Accept-Ranges', 'bytes');

        const status = range ? 206 : 200;
        return new Response(obj.body, { status, headers });
      }
    } catch {
      // Check next candidate
    }
  }

  return new Response('Not Found', { status: 404 });
};
