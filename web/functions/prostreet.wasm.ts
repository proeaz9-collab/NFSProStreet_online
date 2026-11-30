interface Env {
  GAME_BUCKET?: R2Bucket;
  R2_BUCKET?: R2Bucket;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const bucket = context.env.GAME_BUCKET || context.env.R2_BUCKET;
  if (!bucket) {
    return new Response('R2 bucket binding (GAME_BUCKET or R2_BUCKET) not configured', { status: 500 });
  }

  const rangeHeader = context.request.headers.get('range');
  let range: any = undefined;

  if (rangeHeader) {
    const m = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader);
    if (m) {
      const start = parseInt(m[1], 10);
      const end = m[2] ? parseInt(m[2], 10) : undefined;
      range = { offset: start, length: end !== undefined ? end - start + 1 : undefined };
    }
  }

  // Look for prostreet.wasm in R2 bucket
  const obj = await bucket.get('prostreet.wasm', { range });
  if (!obj) {
    return new Response('prostreet.wasm not found in R2 bucket', { status: 404 });
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('Content-Type', 'application/wasm');
  headers.set('etag', obj.httpEtag);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  headers.set('Accept-Ranges', 'bytes');

  return new Response(obj.body, { status: range ? 206 : 200, headers });
};
