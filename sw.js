// Macht die App offline nutzbar. Werke und Fotos liegen in IndexedDB, nicht hier.
// Nur eigene Zwischenspeicher anfassen: unter derselben github.io-Adresse liegen auch andere Apps.
const CACHE = "astwerk-v1";
const DATEIEN = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "icon.svg", "motiv.svg", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "bricolage.woff2", "plexmono.woff2"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(DATEIEN.map((d) => new Request(d, { cache: "no-cache" })))).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("astwerk-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  // Erst Netz (damit Updates ankommen), sonst Zwischenspeicher
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    try { const r = await fetch(e.request, { cache: "no-cache" }); if (r.ok) e.waitUntil(c.put(e.request, r.clone())); return r; }
    catch { return (await c.match(e.request, { ignoreSearch: true })) || (e.request.mode === "navigate" ? await c.match("index.html") : null) || Response.error(); }
  })());
});
