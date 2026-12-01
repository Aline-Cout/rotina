/* Revezo · service worker
 * Estratégia "rede primeiro": sempre tenta a versão mais nova e usa o cache
 * só quando não há conexão. Nunca guarda respostas da API do Firebase
 * (contas e dados), apenas os arquivos do app, o SDK e as fontes.
 */
const VERSION = 'revezo-1.0.0';
const SHELL = [
  'ROTINA.html',
  'PRIVACIDADE.html',
  'styles.css?v=revezo-1.0.0',
  'core.js?v=revezo-1.0.0',
  'app.js?v=revezo-1.0.0',
  'firebase-config.js?v=revezo-1.0.0',
  'manifest.webmanifest',
  'icons/icon.svg',
  'icons/icon-192.png'
];
const CACHEABLE_ORIGINS = [
  'https://www.gstatic.com',     // SDK do Firebase (com SRI)
  'https://fonts.googleapis.com',
  'https://fonts.gstatic.com'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => Promise.all(SHELL.map(url => cache.add(url).catch(() => null))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('revezo-') && k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const allowed = sameOrigin || (CACHEABLE_ORIGINS.includes(url.origin) && (url.origin !== 'https://www.gstatic.com' || url.pathname.startsWith('/firebasejs/')));
  if (!allowed) return; // Firebase Auth/Firestore e demais: direto para a rede

  event.respondWith((async () => {
    const cache = await caches.open(VERSION);
    try {
      const res = await fetch(req);
      if (res && res.ok && (res.type === 'basic' || res.type === 'cors')) cache.put(req, res.clone());
      return res;
    } catch (err) {
      const cached = await cache.match(req);
      if (cached) return cached;
      if (req.mode === 'navigate') {
        const shell = await cache.match('ROTINA.html');
        if (shell) return shell;
      }
      throw err;
    }
  })());
});
