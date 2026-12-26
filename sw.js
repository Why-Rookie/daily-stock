// 오늘의 주가: 앱으로 설치되게 하고, 인터넷이 잠깐 끊겨도 마지막 화면을 보여 줍니다.
const CACHE = "daily-stock-v24";
const BASE = ["./", "core.js", "core.css", "data.json"];
// 주소 뒤 ?t=… 를 떼고 저장해서, 파일마다 가장 최근 것 하나만 남깁니다
const keyOf = (url) => { const u = new URL(url); return u.origin + u.pathname; };
self.addEventListener("install", (e) => {
  self.skipWaiting();
  // 예전 저장분을 지워도 바로 오프라인으로 열리게 기본 파일을 먼저 담아 둡니다(못 받아도 설치는 됨)
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(BASE.map((u) => new Request(u, { cache: "no-cache" })))).catch(() => {}));
});
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys()
    .then((ks) => Promise.all(ks.filter((k) => k.startsWith("daily-stock-") && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim())
));
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== self.location.origin) return;
  // 늘 새 가격을 먼저 받아 오고, 안 되면 저장해 둔 화면을 씁니다
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put(keyOf(req.url), copy)).catch(() => {}));
      }
      return res;
    }).catch(() => caches.open(CACHE).then((c) => c.match(keyOf(req.url))).then((r) => r || Response.error()))
  );
});
