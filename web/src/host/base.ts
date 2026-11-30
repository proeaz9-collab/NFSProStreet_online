// Helper to resolve URLs relative to app root (supporting GitHub Pages subpaths)
export function appUrl(rel: string): URL {
  const clean = rel.replace(/^\//, '');
  const loc = typeof location !== 'undefined' ? location : null;
  const path = loc ? loc.pathname : '/';
  const m = /^\/([^/]+)\//.exec(path);
  // If running under a subpath like /NFSProStreet_online/
  const sub = (m && m[1] === 'NFSProStreet_online') ? `/${m[1]}/` : '/';
  const origin = loc ? loc.origin : 'http://localhost';
  return new URL(`${sub}${clean}`, origin);
}
