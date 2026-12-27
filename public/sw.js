/* cxxi PWA v54：页面走「网络优先 + 3 秒兜底缓存」，保证打开就是最新版 */
const VER = 'v129';
const SHELL = ['./manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil((async () => {
    const c = await caches.open(VER);
    await c.addAll(SHELL).catch(() => {});
    /* 首页也预缓存：GitHub Pages 偶尔 503，装到主屏后能直接吃缓存 */
    for (let i = 0; i < 4; i++) {
      try {
        const r = await fetch('./index.html', { cache: 'no-store' });
        if (r && r.ok) { await c.put('./index.html', r.clone()); break; }
      } catch (err) { }
      await new Promise(r => setTimeout(r, 1200));
    }
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k !== VER).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('message', e => {
  if (e.data === 'skip-waiting') self.skipWaiting();
  if (e.data === 'get-ver' && e.ports && e.ports[0]) e.ports[0].postMessage(VER);
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  /* 页面：网络优先，3 秒没回就用缓存 */
  if (req.mode === 'navigate') {
    e.respondWith((async () => {
      const cache = await caches.open(VER);
      const net = fetch(req, { cache: 'no-store' }).then(r => {
        if (r && r.ok) cache.put('./index.html', r.clone());
        return r;
      }).catch(() => null);
      const timeout = new Promise(r => setTimeout(() => r(null), 2200));
      const quick = await Promise.race([net, timeout]);
      if (quick) return quick;
      const cached = await cache.match('./index.html');
      return cached || (await net) || new Response('离线中', { status: 503 });
    })());
    return;
  }
  if (url.pathname.endsWith('/index.html')) {
    e.respondWith(fetch(req, { cache: 'no-store' }).catch(async () => (await caches.open(VER)).match('./index.html') || new Response('', { status: 504 })));
    return;
  }

  /* 静态资源：缓存优先、后台更新 */
  e.respondWith((async () => {
    const cache = await caches.open(VER);
    const cached = await cache.match(req);
    const net = fetch(req).then(r => { if (r && r.ok) cache.put(req, r.clone()); return r; }).catch(() => null);
    return cached || await net || new Response('', { status: 504 });
  })());
});
