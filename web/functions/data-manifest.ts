interface Env {
  GAME_BUCKET: R2Bucket;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  // Try fetching data-manifest.json from the R2 bucket
  const obj = await context.env.GAME_BUCKET.get('data-manifest.json');
  if (obj) {
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('Content-Type', 'application/json');
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
    headers.set('Cache-Control', 'public, max-age=3600');
    return new Response(obj.body, { headers });
  }

  return new Response('{"files":[],"blocks":{"url":"/data/","size":1048576,"max":1}}', {
    headers: {
      'Content-Type': 'application/json',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
};
