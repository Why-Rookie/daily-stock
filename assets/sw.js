// 오늘의 주가: 앱으로 설치되게 하고, 인터넷이 잠깐 끊겨도 마지막 화면을 보여 줍니다.
const CACHE = "daily-stock-v11";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  // 늘 새 가격을 먼저 받아 오고, 안 되면 저장해 둔 화면을 씁니다
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }))
  );
});
