/* Service worker — caches the app shell so Combos installs as a PWA and runs
 * offline. Bump CACHE_VERSION when you change shipped assets so users pick up
 * the new build instead of an old cached copy.
 *
 * Strategy: cache-first for same-origin GETs, falling back to network. The
 * Firebase CDN and Firestore endpoints are cross-origin and skipped entirely,
 * so the leaderboard simply doesn't work offline (everything else does).
 */
const CACHE_VERSION = "v5";
const CACHE = `combos-${CACHE_VERSION}`;

const SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./app.js",
  "../no-zoom.js",
  "../scores.js",
  "./puzzles.js",
  "./identity.js",
  "./firebase-config.js",
  "./leaderboard.js",
  "./manifest.json",
  "./icon.svg",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

// Caches are shared by the whole site, so only clear out this folder's old ones.
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith("combos-") && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== self.location.origin) return;        // skip cross-origin
  if (e.request.method !== "GET") return;
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      if (res.ok) {
        const clone = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, clone));
      }
      return res;
    }).catch(() => hit))
  );
});
