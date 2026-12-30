// Adds the cross-origin isolation headers on hosts that cannot send them, such as GitHub Pages.
// With them the dart detector may use several processor cores.
addEventListener('install', () => skipWaiting());
addEventListener('activate', (e) => e.waitUntil(clients.claim()));
addEventListener('fetch', (e) => {
  const q = e.request;
  if (new URL(q.url).origin !== location.origin || (q.cache === 'only-if-cached' && q.mode !== 'same-origin')) return;
  e.respondWith(fetch(q).then((r) => {
    if (!r.status || r.type === 'opaqueredirect') return r;
    const headers = new Headers(r.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin'); headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response([204, 304].includes(r.status) ? null : r.body, { status: r.status, statusText: r.statusText, headers });
  }));
});
