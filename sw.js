// Light Lab service worker: keeps the lab usable offline after the first visit.
// __PHOTO_REV__ is replaced at build time with a hash of the whole build, so
// each deploy gets a fresh cache/worker and older caches drop on activate.
const REV = "__PHOTO_REV__"
const CACHE = "light-lab-" + REV
const CORE = [
  "./",
  "./index.html",
  "./app.js",
  "./lab.css",
  "./icon.svg",
  "./icon-192.png",
  "./icon-512.png",
  "./manifest.webmanifest",
  "./fonts/openmono-kinky-400.woff2",
  "./fonts/openmono-brand-700.woff2",
  "./fonts/openmono-cond-500.woff2",
  "./fonts/openmono-brand-500.woff2",
  "./photo.wasm?v=" + REV,
]

self.addEventListener("install", e => {
  e.waitUntil(
    caches.open(CACHE)
      .then(c => c.addAll(CORE))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith("light-lab-") && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", e => {
  const req = e.request
  if (req.method !== "GET") return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // Pages: network first so a fresh deploy shows up immediately, cached shell offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then(res => {
          const copy = res.clone()
          caches.open(CACHE).then(c => c.put("./index.html", copy))
          return res
        })
        .catch(() => caches.match("./index.html")),
    )
    return
  }

  // Assets: stale-while-revalidate. The cache name carries the hashed wasm rev,
  // so stale entries can only belong to this same build.
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => {
      const net = fetch(req).then(res => {
        if (res && res.ok) {
          const copy = res.clone()
          caches.open(CACHE).then(c => c.put(req, copy))
        }
        return res
      }).catch(() => hit || Response.error())
      return hit || net
    }),
  )
})
