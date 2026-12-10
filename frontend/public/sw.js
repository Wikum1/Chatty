const version = "1";
const publicCache = "chatty-pwa-public-" + version;
const assetCache = "chatty-pwa-assets-" + version;
const offlinePage = "/offline.html";
const publicPaths = [
  offlinePage,
  "/manifest.webmanifest",
  "/icons/chatty-192.png",
  "/icons/chatty-512.png",
  "/icons/chatty-maskable-512.png",
  "/icons/chatty-apple-180.png",
  "/icons/chatty-favicon-64.png"
];
const staticAsset = /^\/_next\/static\/(?:chunks|css|media)\/.+\.(?:js|css|woff2?|ttf|webp|png|avif|jpe?g|svg)$/i;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(publicCache);
    await cache.addAll(publicPaths.map((path) => new Request(path, { cache: "reload", credentials: "omit" })));
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) =>
      (name.startsWith("chatty-pwa-public-") || name.startsWith("chatty-pwa-assets-")) && name !== publicCache && name !== assetCache
    ).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data?.type !== "CHATTY_ACTIVATE_UPDATE" || !event.source?.url) return;
  if (new URL(event.source.url).origin === self.location.origin) event.waitUntil(self.skipWaiting());
});

async function navigate(request) {
  try { return await fetch(request, { cache: "no-store" }); }
  catch {
    const cache = await caches.open(publicCache);
    return (await cache.match(offlinePage)) ?? new Response("Chatty is offline. Reconnect and reload to continue.", {
      status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
    });
  }
}

async function publicFile(request) {
  const cache = await caches.open(publicCache);
  return (await cache.match(request)) ?? fetch(request);
}

async function staticFile(request) {
  const cache = await caches.open(assetCache);
  const stored = await cache.match(request);
  if (stored) return stored;
  const response = await fetch(request);
  if (response.status === 200 && response.type === "basic" && !response.redirected &&
    !/\b(?:private|no-store)\b/i.test(response.headers.get("Cache-Control") ?? "")) {
    try {
      await cache.put(request, response.clone());
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - 90)).map((key) => cache.delete(key)));
    } catch {
      // Public assets remain usable when device storage runs out.
    }
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || request.headers.has("Authorization") || request.headers.has("Range") ||
    (request.cache === "only-if-cached" && request.mode !== "same-origin")) return;
  const target = new URL(request.url);
  if (target.origin !== self.location.origin || /^\/api(?:\/|$)/i.test(target.pathname)) return;
  if (request.mode === "navigate") event.respondWith(navigate(request));
  else if (!target.search && publicPaths.includes(target.pathname)) event.respondWith(publicFile(request));
  else if (!target.search && staticAsset.test(target.pathname)) event.respondWith(staticFile(request));
});
