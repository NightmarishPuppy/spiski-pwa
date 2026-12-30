// Service worker: network-first для свежести при разработке, cache fallback для офлайна.
const CACHE = 'spiski-shell-v0.17.0';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './src/app.js',
  './src/parse.js',
  './src/calendar.js',
  './src/backup.js',
  './src/sync.js',
  './src/telegram.js',
  './src/reminders.js',
  './src/shared.js',
  './src/firebase-config.js',
  './src/vendor/firebase-app-compat.js',
  './src/vendor/firebase-auth-compat.js',
  './src/vendor/firebase-firestore-compat.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      // cache: 'reload' — чтобы новый service worker не сохранил в новый кэш
      // старые файлы из HTTP-кэша браузера (актуально для Telegram/WebView).
      .then((cache) => cache.addAll(ASSETS.map((asset) => new Request(asset, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      let response;
      try {
        // Обходим HTTP-кэш браузера/Telegram WebView, иначе после обновления
        // можно снова получить старые index.html или app.js с max-age.
        response = await fetch(request, { cache: 'no-store' });
      } catch {
        response = await fetch(request);
      }
      if (response && response.ok && response.type === 'basic') {
        cache.put(request, response.clone());
      }
      return response;
    } catch {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await cache.match('./index.html');
        if (shell) return shell;
      }
      return new Response('Нет подключения к сети, а эта страница ещё не сохранена в кэше.', {
        status: 503,
        headers: { 'Content-Type': 'text/plain; charset=utf-8' }
      });
    }
  })());
});
