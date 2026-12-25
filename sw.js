// Ingesture service worker: offline app shell + Android share target.
// Docs: MDN share_target ("Receiving share data using POST"), checked 2026-11-24 via Context7.

const CACHE = 'ingesture-v27';
const SHELL = [
  './', './index.html', './app.css', './app.js', './manifest.webmanifest',
  './lib/capture.mjs', './lib/github.mjs', './lib/queue.mjs', './lib/image.mjs', './lib/sender.mjs',
  './lib/schedule.mjs', './lib/requests.mjs', './lib/week.mjs', './lib/notefile.mjs', './lib/gym.mjs', './lib/session.mjs', './lib/cardio.mjs', './lib/ask.mjs', './lib/review.mjs', './lib/goals.mjs', './lib/preferences.mjs', './lib/suggestions.mjs', './lib/fileupload.mjs', './lib/changes.mjs', './lib/daysummary.mjs', './lib/linktext.mjs', './lib/bone.mjs', './lib/day.mjs', './lib/talk.mjs', './lib/calendar-login.mjs', './lib/calendar-api.mjs', './lib/calendar-queue.mjs', './lib/events.mjs', './lib/drag.mjs', './lib/month.mjs', './lib/year.mjs', './lib/pomodoro.mjs', './lib/replan.mjs', './lib/rest.mjs', './lib/repair-day.mjs', './lib/done.mjs',
  './look-first.js', './look.mjs', './shell.mjs', './talk.mjs', './learned.mjs', './no-room.mjs', './schedule-tab.mjs', './week-view.mjs', './goals-view.mjs', './day-files.mjs', './requests-out.mjs', './block-sheet.mjs', './ask-tab.mjs', './calendar-settings.mjs', './calendar-store.mjs', './calendar-changes.mjs', './event-form.mjs', './drag.mjs', './month-view.mjs', './year-view.mjs',
  './icons/icon-192.png', './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function saveShared(record) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('ingesture', 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('shared')) db.createObjectStore('shared', { keyPath: 'id' });
    };
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('shared', 'readwrite');
      tx.objectStore('shared').put({ id: 'latest', ...record });
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    };
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);

  // Android share sheet → POST ./share (multipart). Store it, then open the app prefilled.
  if (event.request.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share')) {
    event.respondWith((async () => {
      const form = await event.request.formData();
      const images = form.getAll('image')
        .filter((f) => f && typeof f === 'object' && f.size > 0 && String(f.type).startsWith('image/'));
      await saveShared({
        title: String(form.get('title') || ''),
        text: String(form.get('text') || ''),
        url: String(form.get('url') || ''),
        images,
      });
      return Response.redirect('./?shared=1', 303);
    })());
    return;
  }

  // Never cache GitHub API calls, the calendar service or anything that isn't a GET.
  if (event.request.method !== 'GET' || url.hostname === 'api.github.com' || url.hostname.endsWith('.supabase.co')) return;

  // The app's own files: network first, so a new version arrives as soon as it is
  // published; the cache is only the offline fallback. No version bump needed.
  if (url.origin === self.location.origin) {
    // Opening the app (any ?tab=… link) is stored as index.html; other pages, such as
    // privacy.html, under their own address, so they never replace the offline app.
    const scope = new URL(self.registration.scope).pathname;
    const isApp = event.request.mode === 'navigate' && (url.pathname === scope || url.pathname === `${scope}index.html`);
    const key = isApp ? './index.html' : event.request;
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(key, copy));
          }
          return res;
        })
        .catch(async () => (await caches.match(key)) || Response.error()),
    );
    return;
  }

  // Google Fonts never change: cache first.
  event.respondWith(
    caches.match(event.request).then((hit) => hit || fetch(event.request).then((res) => {
      if (res.ok || res.type === 'opaque') {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(event.request, copy));
      }
      return res;
    })),
  );
});
