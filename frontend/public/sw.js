const version = "2";
const publicCache = "chatty-pwa-public-" + version;
const assetCache = "chatty-pwa-assets-" + version;
const shellCache = "chatty-pwa-shell-" + version;
const appShell = "/chat";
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
let warmTask;
let lastWarm = 0;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(publicCache);
    await cache.addAll(publicPaths.map((path) => new Request(path, { cache: "reload", credentials: "omit" })));
    await warmShell();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) =>
      (name.startsWith("chatty-pwa-public-") || name.startsWith("chatty-pwa-assets-") || name.startsWith("chatty-pwa-shell-")) &&
        ![publicCache, assetCache, shellCache].includes(name)
    ).map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (!event.source?.url || new URL(event.source.url).origin !== self.location.origin) return;
  if (event.data?.type === "CHATTY_ACTIVATE_UPDATE") event.waitUntil(self.skipWaiting());
  if (event.data?.type === "CHATTY_WARM_SHELL") event.waitUntil(warmShell());
});

function warmShell() {
  if (warmTask) return warmTask;
  if (Date.now() - lastWarm < 10 * 60_000) return Promise.resolve();
  warmTask = (async () => {
    const response = await fetch(appShell, { credentials: "omit", cache: "no-store", redirect: "error",
      signal: AbortSignal.timeout(8000) });
    if (response.status !== 200 || response.headers.get("X-Chatty-Public-Shell") !== "1" ||
      !response.headers.get("Content-Type")?.includes("text/html")) return;
    const html = await response.clone().text();
    const paths = [...new Set(Array.from(html.matchAll(/\b(?:src|href)="(\/_next\/static\/[^"?#]+)"/g), (match) => match[1]))]
      .filter((path) => staticAsset.test(path)).slice(0, 70);
    if (!paths.length) return;
    const assets = await Promise.all(paths.map((path) => staticFile(new Request(path, { credentials: "omit", signal: AbortSignal.timeout(8000) }))));
    if (assets.some((asset) => !asset.ok)) return;
    const staticCache = await caches.open(assetCache);
    const cached = await Promise.all(paths.map((path) => staticCache.match(path)));
    if (cached.some((asset) => !asset)) return;
    const cache = await caches.open(shellCache);
    await cache.put(appShell, response);
    lastWarm = Date.now();
  })().catch(() => {}).finally(() => { warmTask = undefined; });
  return warmTask;
}

async function navigate(request) {
  try {
    const response = await fetch(request, { cache: "no-store" });
    if (response.status < 500) return response;
  }
  catch {
    // Continue to the offline response when the public origin cannot be reached.
  }
  if (new URL(request.url).pathname === appShell) {
    const shell = await (await caches.open(shellCache)).match(appShell);
    if (shell) return shell;
  }
  const cache = await caches.open(publicCache);
  return (await cache.match(offlinePage)) ?? new Response("Chatty is offline. Reconnect and reload to continue.", {
    status: 503, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" }
  });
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
