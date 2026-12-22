/* 오늘의 주가 — 두 화면이 함께 쓰는 기능 (자료 읽기, 내 목록, 즐겨찾기, 숫자 모양, 그래프, 뉴스, 소리) */
(function () {
  "use strict";
  var S = {};
  window.S = S;

  /* ---------- 휴대폰에 저장 ---------- */
  S.get = function (k, d) {
    try { var v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch (e) { return d; }
  };
  S.set = function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

  /* ---------- 자료 ---------- */
  S.data = null; S.items = []; S.byCode = {};
  S.load = function () {
    return fetch("data.json?t=" + Date.now(), { cache: "no-store" })
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) {
        S.data = d; S.items = d.items || []; S.byCode = {}; S.coreKey = {};
        S.items.forEach(function (it) { S.byCode[it.code] = it; S.coreKey[it.code.split(".")[0]] = it.code; });
        S.syncDefaults();
        var want = (S.get("myList", []) || []).concat(S.get("myTrades", []).map(function (t) { return t.code; }));
        return S.ensureLite(want).then(function () { return d; });
      });
  };

  /* ---------- 그 밖의 상장 종목(가격과 그래프만) ----------
     전체 목록(all.json)은 찾을 때만, 가격 묶음(px/)은 내 목록에 든 종목 것만 받아요.
     무엇을 골랐는지는 이 기기에만 남고 밖으로 보내지 않아요. */
  S.NB = { kr: 32, us: 128 };   // prices_all.py 의 NB 와 같아야 함
  S.pxBucket = function (code, mk) {
    var h = 0; for (var i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) % 1000003;
    var n = S.NB[mk]; h = h % n; return mk + "-" + (h < 10 ? "00" : h < 100 ? "0" : "") + h;
  };
  S.liteInfo = function () { return S.get("liteInfo", {}); };
  var pxCache = {};
  function pxFile(name) {
    if (!pxCache[name]) pxCache[name] = fetch("px/" + name + ".json?d=" + encodeURIComponent((S.data && S.data.updated_kst || "").slice(0, 13)))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }).catch(function () { return null; });
    return pxCache[name];
  }
  function ymdDate(n) { var t = S.ymd(n); return new Date(t.y, t.m - 1, t.d); }
  function chgAt(c, k) { var n = c.length; return n > k ? (c[n - 1] / c[n - 1 - k] - 1) * 100 : null; }
  function liteItem(code, inf, px) {
    var kr = inf[1] === "KS" || inf[1] === "KQ";
    var it = { code: code, name: inf[0], market: kr ? "한국" : "미국", kind: inf[2] === "E" ? "ETF" : "주식", cur: kr ? "KRW" : "USD",
      symbol: kr ? code + "." + inf[1] : code, lite: true, def: false, fav: false };
    it.fx = kr ? null : (S.data && S.data.usd_krw) || null;
    var raw = px && px.s && px.s[code];
    if (!raw) { it.error = true; return it; }
    var dates = [], closes = [], lastV = null;
    raw.forEach(function (v, i) {
      if (v == null && lastV == null) return;
      if (v != null) lastV = v;
      dates.push(px.dates[i]); closes.push(lastV);
    });
    while (closes.length > 2 && raw[raw.length - 1] == null && closes[closes.length - 1] === closes[closes.length - 2]) { closes.pop(); dates.pop(); raw = raw.slice(0, -1); }
    if (closes.length < 2) { it.error = true; return it; }
    var n = closes.length, last = closes[n - 1], prev = closes[n - 2], yr = closes.slice(-252);
    var avg = function (k) { if (n < k) return null; var s = 0; for (var i = n - k; i < n; i++) s += closes[i]; return s / k; };
    var dd = ymdDate(dates[n - 1]);
    it.dates = dates; it.closes = closes; it.last = last; it.prev = prev; it.pct = (last / prev - 1) * 100;
    it.when = (dd.getMonth() + 1) + "월 " + dd.getDate() + "일(" + "일월화수목금토"[dd.getDay()] + ")";
    it.w = chgAt(closes, 5); it.m = chgAt(closes, 21); it.m3 = chgAt(closes, 63); it.y = n > 240 ? chgAt(closes, Math.min(252, n - 1)) : null;
    it.hi = Math.max.apply(null, yr); it.lo = Math.min.apply(null, yr); it.ma20 = avg(20); it.ma60 = avg(60);
    it.big = Math.abs(it.pct) >= ((S.data && S.data.mover_pct) || 3);
    return it;
  }
  S.lite = [];
  S.ensureLite = function (codes) {
    var info = S.liteInfo(), l = S.get("myList", null), fixed = false;
    // 나중에 자세히 계산하는 종목이 되면 그쪽으로 바꿔 줘요
    if (Array.isArray(l)) l = l.map(function (c) { if (!S.byCode[c] && S.coreKey[c]) { fixed = true; return S.coreKey[c]; } return c; });
    if (fixed) S.saveList(l.filter(function (c, i) { return l.indexOf(c) === i; }));
    var need = (codes || []).filter(function (c, i, a) { return a.indexOf(c) === i && !S.byCode[c] && info[c]; });
    if (!need.length) return Promise.resolve();
    var files = {};
    need.forEach(function (c) { files[S.pxBucket(c, info[c][1] === "US" ? "us" : "kr")] = 1; });
    var names = Object.keys(files);
    return Promise.all(names.map(pxFile)).then(function (res) {
      var got = {}; names.forEach(function (nm, i) { got[nm] = res[i]; });
      need.forEach(function (c) {
        var it = liteItem(c, info[c], got[S.pxBucket(c, info[c][1] === "US" ? "us" : "kr")]);
        S.byCode[c] = it; S.lite.push(it);
      });
    });
  };
  var allP = null;
  S.loadAll = function () {
    if (!allP) allP = fetch("all.json?d=" + encodeURIComponent((S.data && S.data.updated_kst || "").slice(0, 10)))
      .then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { S.all = (d.rows || []).filter(function (x) { return !S.coreKey[x[0]]; }); S.allDate = d.updated; return S.all; })
      .catch(function (e) { allP = null; throw e; });
    return allP;
  };
  // 찾기: 한 글자만 쳐도 그 글자가 든 종목을 보여 줘요. 미국 주식은 한글 이름(x[4])으로도 찾아요.
  S.OLD_TICKER = { sq: "XYZ", fb: "META", twtr: "", fisv: "FI" };
  function normQ(q) { return (q || "").replace(/\s+/g, "").toLowerCase(); }
  function hitScore(q, cd, nm, ko) {
    if (cd === q) return 0;
    if (nm === q || ko === q) return 1;
    if (nm.indexOf(q) === 0 || (ko && ko.indexOf(q) === 0)) return 2;
    if (cd.indexOf(q) === 0) return 3;
    if (nm.indexOf(q) > 0 || (ko && ko.indexOf(q) > 0)) return 4;
    return -1;
  }
  S.searchAll = function (q, f, limit) {
    q = normQ(q); if (!q || !S.all) return [];
    var old = S.OLD_TICKER[q], hits = [];
    for (var i = 0; i < S.all.length; i++) {
      var x = S.all[i];
      if (f === "us" && (x[2] !== "US" || x[3] === "E")) continue;
      if (f === "kr" && (x[2] === "US" || x[3] === "E")) continue;
      if (f === "etf" && x[3] !== "E") continue;
      var cd = x[0].toLowerCase(), sc = old && x[0] === old ? 0 : hitScore(q, cd, x[1].replace(/\s+/g, "").toLowerCase(), x[4] ? x[4].replace(/\s+/g, "").toLowerCase() : "");
      if (sc < 0 && x[5]) sc = x[5].toLowerCase().split(" ").some(function (w) { return w.indexOf(q) === 0; }) ? 2 : x[5].toLowerCase().replace(/\s+/g, "").indexOf(q) >= 0 ? 4 : -1;
      if (sc >= 0) hits.push([sc, x]);
    }
    hits.sort(function (a, b) {
      var x = a[1], y = b[1];
      return a[0] - b[0] || (x[3] === "E") - (y[3] === "E") || (x[2] === "US") - (y[2] === "US") || S.dispName(x).length - S.dispName(y).length;
    });
    return hits.slice(0, limit || 30).map(function (h) { return h[1]; });
  };
  // 자세히 보는 종목 찾기 (같은 규칙, 잘 맞는 것부터)
  S.searchItems = function (q, f) {
    q = normQ(q);
    var r = S.items.filter(function (it) { return !f || S.filterKind(it, f); });
    if (!q) return r;
    var old = S.OLD_TICKER[q];
    return r.map(function (it) { return [old && it.code === old ? 0 : hitScore(q, it.code.toLowerCase(), it.name.replace(/\s+/g, "").toLowerCase(), (it.symbol || "").toLowerCase()), it]; })
      .filter(function (h) { return h[0] >= 0; }).sort(function (a, b) { return a[0] - b[0] || a[1].name.length - b[1].name.length; }).map(function (h) { return h[1]; });
  };
  S.dispName = function (x) { return x[4] || x[1]; };
  S.rowTag = function (x) { return (x[2] === "US" ? "미국" : x[2] === "KQ" ? "코스닥" : "코스피") + (x[3] === "E" ? " · ETF" : "") + " · " + x[0] + (x[4] ? " · " + x[1].replace(/,?\s*(Inc\.?|Corp\.?|Common Stock|Class [A-C]).*$/i, "") : ""); };
  S.addLite = function (x) {
    var info = S.liteInfo(); info[x[0]] = [S.dispName(x), x[2], x[3]]; S.set("liteInfo", info);
    S.addCode(x[0]);
    return S.ensureLite([x[0]]);
  };

  /* ---------- 내 목록 (더하기·빼기·순서) ---------- */
  S.defaultList = function () {
    return S.items.filter(function (it) { return it.def; }).map(function (it) { return it.code; });
  };
  S.myList = function () {
    var l = S.get("myList", null);
    if (!Array.isArray(l)) l = S.defaultList();
    return l.filter(function (c) { return S.byCode[c]; });
  };
  S.saveList = function (l) { S.set("myList", l); };
  // 가족이 기본 목록(종목목록.txt)에 새 종목을 넣으면, 이미 목록을 고친 기기에도 한 번 더해 줍니다
  var FIRST_DEFS = ["PLTR", "NVDA", "AAPL", "GOOGL", "RGTI", "TSLA", "SMR", "AMD", "AMZN"];
  S.newDefs = [];
  S.syncDefaults = function () {
    var seen = S.get("seenDefs", FIRST_DEFS), l = S.get("myList", null), changed = false;
    S.defaultList().forEach(function (c) {
      if (seen.indexOf(c) >= 0) return;
      seen.push(c);
      if (Array.isArray(l) && l.indexOf(c) < 0) { l.push(c); changed = true; S.newDefs.push(c); }
    });
    S.set("seenDefs", seen);
    if (changed) S.saveList(l);
  };
  S.inList = function (c) { return S.myList().indexOf(c) >= 0; };
  S.addCode = function (c) { var l = S.get("myList", null); if (!Array.isArray(l)) l = S.defaultList(); if (l.indexOf(c) < 0) { l.push(c); S.saveList(l); } };
  S.removeCode = function (c) { S.saveList(S.myList().filter(function (x) { return x !== c; })); };
  S.moveCode = function (c, dir) {
    var l = S.myList(), i = l.indexOf(c), j = i + dir;
    if (i < 0 || j < 0 || j >= l.length) return;
    l.splice(i, 1); l.splice(j, 0, c); S.saveList(l);
  };
  S.resetList = function () { try { localStorage.removeItem("myList"); } catch (e) {} };

  /* ---------- 즐겨찾기 (예전 저장 방식 그대로) ---------- */
  S.isFav = function (c) {
    var add = S.get("favAdded", []), del = S.get("favRemoved", []);
    var it = S.byCode[c];
    return add.indexOf(c) >= 0 || (!!(it && it.fav) && del.indexOf(c) < 0);
  };
  S.toggleFav = function (c) {
    var add = S.get("favAdded", []).filter(function (x) { return x !== c; });
    var del = S.get("favRemoved", []).filter(function (x) { return x !== c; });
    var on = !S.isFav(c), it = S.byCode[c];
    if (on && !(it && it.fav)) add.push(c);
    if (!on && it && it.fav) del.push(c);
    S.set("favAdded", add); S.set("favRemoved", del);
    return on;
  };

  /* ---------- 산 가격 ---------- */
  S.buys = function () { return S.get("buy", {}); };
  // 더 산 기록을 더하면 평균단가를 다시 계산해요 (이 기기에만 저장)
  S.addBuy = function (c, p, q) {
    var b = S.buys()[c];
    if (!b || !b.p || !b.q) { S.setBuy(c, p, q); return; }
    var nq = b.q + q, np = (b.p * b.q + p * q) / nq;
    S.setBuy(c, Math.round(np * 10000) / 10000, nq);
  };
  S.setBuy = function (c, p, q) { var b = S.buys(); if (p > 0) b[c] = { p: p, q: q > 0 ? q : 0 }; else delete b[c]; S.set("buy", b); };
  S.mine = function (it) {
    var b = S.buys()[it.code];
    if (!b || !b.p || it.last == null) return null;
    var r = (it.last / b.p - 1) * 100;
    var out = { p: b.p, q: b.q, r: r };
    if (b.q) {
      var k = it.cur === "USD" && it.fx ? it.fx : (it.cur === "KRW" ? 1 : null);
      out.gain = (it.last - b.p) * b.q; out.value = it.last * b.q; out.cost = b.p * b.q;
      if (k) { out.gainW = out.gain * k; out.valueW = out.value * k; out.costW = out.cost * k; }
    }
    return out;
  };

  /* ---------- 숫자 모양 ---------- */
  function comma(n, dec) {
    if (n == null || isNaN(n)) return "-";
    return Number(n).toLocaleString("ko-KR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  }
  S.comma = comma;
  S.decOf = function (it, v) { return it.cur === "KRW" ? 0 : (Math.abs(v == null ? it.last : v) < 1 ? 4 : 2); };
  S.price = function (it, v) {
    v = v == null ? it.last : v;
    if (v == null) return "-";
    if (it.cur === "KRW") return comma(v, 0) + "원";
    if (it.cur === "USD") return "$" + comma(v, S.decOf(it, v));
    return comma(v, S.decOf(it, v)) + " " + it.cur;
  };
  S.won = function (v) {
    if (v == null || isNaN(v)) return "-";
    var a = Math.abs(v), s = v < 0 ? "-" : "";
    if (a >= 1e8) return s + comma(a / 1e8, a >= 1e10 ? 0 : 1) + "억원";
    if (a >= 1e4) return s + comma(Math.round(a / 1e4), 0) + "만원";
    return s + comma(Math.round(a), 0) + "원";
  };
  S.inWon = function (it, v) {
    v = v == null ? it.last : v;
    if (it.cur !== "USD" || !it.fx || v == null) return null;
    return comma(Math.round(v * it.fx), 0) + "원";
  };
  S.pct = function (v, d) {
    if (v == null || isNaN(v)) return "-";
    d = d == null ? 2 : d;
    return (v > 0 ? "+" : v < 0 ? "−" : "") + comma(Math.abs(v), d) + "%";
  };
  S.cls = function (v) { return v == null || isNaN(v) || Math.abs(v) < 0.005 ? "flat" : v > 0 ? "up" : "down"; };
  S.arrow = function (v) { return S.cls(v) === "up" ? "▲" : S.cls(v) === "down" ? "▼" : ""; };
  S.diff = function (it) {
    if (it.last == null || it.prev == null) return "-";
    var d = it.last - it.prev;
    var s = it.cur === "KRW" ? comma(Math.abs(d), 0) + "원" : (it.cur === "USD" ? "$" : "") + comma(Math.abs(d), S.decOf(it, d));
    return S.arrow(d) + " " + s;
  };
  S.esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  };
  S.safeUrl = function (u) { return /^https:\/\/[^\s"'<>]+$/.test(u || "") ? u : ""; };
  S.ymd = function (n) { var s = String(n); while (s.length < 6) s = "0" + s; return { y: 2000 + +s.slice(0, 2), m: +s.slice(2, 4), d: +s.slice(4, 6) }; };
  S.dateTxt = function (n, withYear) { var t = S.ymd(n); return (withYear ? t.y + "년 " : "") + t.m + "월 " + t.d + "일"; };
  S.timeAgo = function (iso) {
    if (!iso) return "";
    var t = Date.parse(iso); if (isNaN(t)) return "";
    var m = Math.round((Date.now() - t) / 60000);
    if (m < 1) return "방금";
    if (m < 60) return m + "분 전";
    if (m < 60 * 24) return Math.round(m / 60) + "시간 전";
    if (m < 60 * 24 * 7) return Math.round(m / 1440) + "일 전";
    var d = new Date(t); return (d.getMonth() + 1) + "월 " + d.getDate() + "일";
  };
  S.tag = function (it) {
    return (it.market === "한국" ? "국내" : "미국") + (it.kind === "ETF" ? " · ETF" : "") + " · " + it.code.replace(/\.(KS|KQ)$/, "");
  };

  /* ---------- 고르기·찾기 ---------- */
  S.match = function (it, q) {
    if (!q) return true;
    q = q.replace(/\s+/g, "").toLowerCase();
    return (it.name + it.code + (it.symbol || "") + (it.en || "")).replace(/\s+/g, "").toLowerCase().indexOf(q) >= 0;
  };
  S.filterKind = function (it, f) {
    if (f === "us") return it.market === "미국" && it.kind !== "ETF";
    if (f === "kr") return it.market === "한국" && it.kind !== "ETF";
    if (f === "etf") return it.kind === "ETF";
    return true;
  };

  /* ---------- 그래프 ---------- */
  S.PERIODS = [["한 달", 21], ["석 달", 63], ["6개월", 126], ["1년", 260]];
  S.slice = function (it, days) {
    var n = Math.min(days + 1, (it.closes || []).length);
    return { dates: it.dates.slice(-n), closes: it.closes.slice(-n) };
  };
  // 이동 평균(전체 종가로 계산해서 그래프 기간만큼 잘라 씀)
  S.ma = function (it, len) {
    var c = it.closes || [], out = [], sum = 0, cnt = 0, q = [];
    for (var i = 0; i < c.length; i++) {
      var v = c[i]; q.push(v); if (v != null) { sum += v; cnt++; }
      if (q.length > len) { var o = q.shift(); if (o != null) { sum -= o; cnt--; } }
      out.push(q.length === len && cnt === len ? sum / len : null);
    }
    return out;
  };
  // 평균선: 그날까지 지난 며칠 동안의 평균 가격. 그래프 기간보다 긴 평균선은 그 화면에서 빼요
  S.LINES_ALL = { ma5: ["ma5", "1주일 평균선", 5, "#4a4a4a", "2 3"], ma20: ["ma20", "한 달 평균선", 20, "#4a4a4a", "5 4"], ma60: ["ma60", "석 달 평균선", 60, "#a3a3a3", ""] };
  // 평균선 읽는 법: 그림 먼저, 글은 접어 두기
  S.maHelp = function (it, days) {
    var ls = S.linesFor(days), c = it.closes || [], last = it.last != null ? it.last : c[c.length - 1];
    var chips = ls.map(function (l) {
      var m = S.ma(it, l[2]), v = m[m.length - 1]; if (v == null || !last) return "";
      var r = (last / v - 1) * 100, up = r >= 0;
      return '<span class="ma-chip ' + (up ? "up" : "down") + '">지금 ' + S.esc(l[1].replace(" 평균선", " 평균")) + "보다 <b>" + (up ? "▲" : "▼") + " " + Math.abs(r).toFixed(0) + "% " + (up ? "위" : "아래") + "</b> · " + (up ? "비싼 편" : "싼 편") + "</span>";
    }).join("");
    var pic = '<svg class="ma-pic" viewBox="0 0 220 64" aria-hidden="true">' +
      '<path d="M6 46 C40 44 70 40 110 34 S180 26 214 22" fill="none" stroke="#9a9a9a" stroke-width="2.5" stroke-dasharray="6 4"/>' +
      '<path d="M6 50 C30 54 50 30 80 28 S120 8 150 12 S190 20 214 6" fill="none" stroke="#111" stroke-width="2.5"/>' +
      '<text x="150" y="8" font-size="11" font-weight="800" fill="#e42939">▲ 위 = 비싼 편</text>' +
      '<text x="10" y="62" font-size="11" font-weight="800" fill="#1e6fe8">▼ 아래 = 싼 편</text></svg>';
    return '<div class="ma-help"><div class="ma-row">' + pic + '<div class="ma-key"><div><i class="ln"></i>가격</div><div><i class="ln dash"></i>평균선</div></div></div>' +
      (chips ? '<div class="ma-chips">' + chips + "</div>" : "") +
      '<details class="ma-more"><summary>평균선이 뭔가요?</summary><p>그날까지 ' + ls.map(function (l) { return l[1].replace(" 평균선", ""); }).join("·") +
      " 가격을 평균 낸 값을 날마다 이은 선이에요. 그래프를 누르면 평균에 쓴 날들이 옅게 칠해져요.</p></details></div>";
  };
  // 볼린저밴드: N일 평균선 위아래로 2배 표준편차만큼 띠를 그려요
  S.BB_N = [5, 10, 20, 60, 120];
  S.bbands = function (it, n) {
    var c = it.closes || [], mid = S.ma(it, n), up = [], dn = [];
    for (var i = 0; i < c.length; i++) {
      if (mid[i] == null) { up.push(null); dn.push(null); continue; }
      var ss = 0; for (var j = i - n + 1; j <= i; j++) ss += (c[j] - mid[i]) * (c[j] - mid[i]);
      var sd = Math.sqrt(ss / n); up.push(mid[i] + 2 * sd); dn.push(mid[i] - 2 * sd);
    }
    return { mid: mid, up: up, dn: dn };
  };
  S.bbLabel = function (n) { return n === 5 ? "5일(1주일)" : n === 20 ? "20일(한 달)" : n === 60 ? "60일(석 달)" : n === 120 ? "120일(반년)" : n + "일"; };
  // 기간마다 다른 색 (오름 빨강·내림 파랑과 헷갈리지 않는 색)
  S.BB_COL = { 5: "#8b5cf6", 10: "#0d9488", 20: "#f59e0b", 60: "#65a30d", 120: "#64748b" };
  // 상태: { on: 켜짐, ns: [고른 기간들] } (예전 {n} 모양도 받아요)
  S.bbState = function (key) {
    var st = S.get(key, null) || { on: false, ns: [20] };
    if (!st.ns) st.ns = st.n ? [st.n] : [20];
    delete st.n; return st;
  };
  S.bbList = function (st) { return st.on ? S.BB_N.filter(function (n) { return st.ns.indexOf(n) >= 0; }) : []; };
  S.bbClick = function (st, bt) {
    if (bt.hasAttribute("data-bb")) { st.on = !st.on; if (st.on && !st.ns.length) st.ns = [20]; return true; }
    if (bt.hasAttribute("data-bbn")) {
      var n = +bt.getAttribute("data-bbn"), k = st.ns.indexOf(n);
      if (k >= 0) st.ns.splice(k, 1); else st.ns.push(n);
      if (!st.ns.length) st.on = false;
      return true;
    }
    return false;
  };
  // 볼린저밴드 고르는 줄 + 그림 설명 (켜짐이면 지금 띠 안 어디쯤인지 기간마다)
  S.bbBar = function (it, st) {
    var h = '<div class="bb-bar"><button class="bb-on' + (st.on ? " on" : "") + '" data-bb="toggle" aria-pressed="' + !!st.on + '">' + (st.on ? "✓ " : "") + "볼린저밴드</button>";
    if (st.on) h += S.BB_N.map(function (n) {
      var on = st.ns.indexOf(n) >= 0, c = S.BB_COL[n];
      return '<button class="bb-n' + (on ? " on" : "") + '" data-bbn="' + n + '" aria-pressed="' + on + '" style="' + (on ? "background:" + c + ";border-color:" + c + ";color:#fff" : "border-color:" + c + ";color:" + c) + '">' + (on ? "✓ " : "") + n + "일</button>";
    }).join("") + '<span class="bb-tip">여러 개 골라도 돼요</span>';
    h += "</div>";
    var list = S.bbList(st); if (!list.length) return h;
    var k = (it.closes || []).length - 1, last = it.last != null ? it.last : (it.closes || [])[k];
    var rows = list.map(function (n) {
      var b = S.bbands(it, n); if (b.up[k] == null || !(b.up[k] > b.dn[k])) return "";
      var pos = Math.max(0, Math.min(1, (last - b.dn[k]) / (b.up[k] - b.dn[k])));
      var word = pos >= 0.9 ? "위 끝 근처 · 짧게 많이 오른 편" : pos >= 0.65 ? "위쪽 · 오른 편" : pos <= 0.1 ? "아래 끝 근처 · 짧게 많이 내린 편" : pos <= 0.35 ? "아래쪽 · 내린 편" : "가운데쯤 · 보통";
      return '<div class="bb-now"><span class="bb-k"><i style="background:' + S.BB_COL[n] + '"></i>' + n + '일</span><div class="bb-track"><i style="left:' + Math.round(pos * 100) + "%;border-color:" + S.BB_COL[n] + '"></i></div><b>' + word + "</b></div>";
    }).join("");
    return h + '<div class="bb-help"><div class="bb-row"><svg class="bb-pic" viewBox="0 0 120 60" aria-hidden="true">' +
      '<path d="M4 12 C30 6 60 16 116 8 L116 50 C80 54 40 46 4 50 Z" fill="#111" fill-opacity=".07" stroke="#9a9a9a" stroke-width="1.2"/>' +
      '<path d="M4 34 C30 28 60 38 116 26" fill="none" stroke="#111" stroke-width="2.4"/></svg>' +
      '<div class="bb-key"><div class="up">▲ 띠 위 끝 = 짧게 많이 오름</div><div class="down">▼ 띠 아래 끝 = 짧게 많이 내림</div></div></div>' +
      (rows ? '<div class="bb-rows"><div class="bb-cap">지금 가격은 띠 안 어디쯤?</div>' + rows + "</div>" : "") +
      '<details class="ma-more"><summary>볼린저밴드가 뭔가요?</summary><p>고른 기간의 평균선 위아래로, 그 기간에 가격이 흔들린 폭의 두 배만큼 띠를 그렸어요. 색이 기간을 뜻해요. 가격은 대부분 띠 안에서 움직여요. 위 끝에 닿으면 짧은 기간에 많이 오른 것이고, 아래 끝에 닿으면 많이 내린 거예요. 짧은 기간 띠는 좁고 빨리 움직이고, 긴 기간 띠는 넓고 느려요. 다음에 오를지 내릴지 알려 주는 건 아니에요.</p></details></div>';
  };
  S.linesFor = function (days) {
    var k = days <= 21 ? ["ma5"] : days <= 63 ? ["ma5", "ma20"] : ["ma20", "ma60"];
    return k.map(function (x) { return S.LINES_ALL[x]; });
  };
  S.LINES = [S.LINES_ALL.ma20, S.LINES_ALL.ma60];
  // 넓이 그래프. 기간의 처음 가격보다 높으면 빨강, 낮으면 파랑.
  // opts: fs, readout(아래 글), tip(떠 있는 설명), lines(평균선 켜짐 {ma20:true}), zoom([시작,끝] 칸), onZoom(fn)
  S.chart = function (box, it, days, opts) {
    opts = opts || {};
    var FS = opts.fs || 12, bw = box.clientWidth || 0;
    var W = bw > 200 ? Math.round(bw) : (opts.w || 640), H = Math.round(Math.max(200, Math.min(320, W * 0.55)));
    var PL = 4, PR = opts.axis === false ? 6 : Math.round(FS * 5.2), PT = 14, PB = Math.round(FS * 2);
    var s = S.slice(it, days), N0 = (it.closes || []).length - s.closes.length;
    var z0 = 0, z1 = s.closes.length - 1;
    if (opts.zoom && opts.zoom[1] - opts.zoom[0] >= 2) { z0 = Math.max(0, opts.zoom[0]); z1 = Math.min(z1, opts.zoom[1]); }
    var dates = s.dates.slice(z0, z1 + 1), c = s.closes.slice(z0, z1 + 1), n = c.length;
    if (n < 2) { box.innerHTML = '<p class="empty-note">그래프를 그릴 자료가 부족해요.</p>'; return; }
    var lines = (opts.lines ? S.linesFor(days).filter(function (l) { return opts.lines[l[0]]; }) : []).map(function (l) {
      return { k: l[0], name: l[1], len: l[2], col: l[3], dash: l[4], v: S.ma(it, l[2]).slice(N0 + z0, N0 + z1 + 1) };
    });
    var all = c.filter(function (v) { return v != null; });
    lines.forEach(function (l) { l.v.forEach(function (v) { if (v != null) all.push(v); }); });
    var bbs = [].concat(opts.bb || []).filter(Boolean).map(function (bn) {
      var bf = S.bbands(it, bn), sl = function (a) { return a.slice(N0 + z0, N0 + z1 + 1); };
      var o = { n: bn, col: S.BB_COL[bn] || "#8a8a8a", mid: sl(bf.mid), up: sl(bf.up), dn: sl(bf.dn) };
      o.up.forEach(function (v) { if (v != null) all.push(v); }); o.dn.forEach(function (v) { if (v != null) all.push(v); });
      return o;
    });
    var avg = opts.avg > 0 ? opts.avg : null;
    if (avg) all.push(avg);
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all);
    if (hi === lo) { hi += 1; lo -= 1; }
    var pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    if (opts.axis !== false) {
      var lw = Math.max(S.price(it, hi).length, S.price(it, lo).length);
      PR = Math.round(FS * 0.6 * lw) + 10;
    }
    var X = function (i) { return PL + (W - PL - PR) * i / (n - 1); };
    var Y = function (v) { return PT + (H - PT - PB) * (hi - v) / (hi - lo); };
    var poly = function (arr) {
      var segs = [], cur = [];
      arr.forEach(function (v, i) { if (v == null) { if (cur.length) segs.push(cur); cur = []; } else cur.push(X(i).toFixed(1) + "," + Y(v).toFixed(1)); });
      if (cur.length) segs.push(cur);
      return segs;
    };
    var first = c[0], last = c[n - 1], up = last >= first, col = up ? "#e42939" : "#1e6fe8";
    var gid = "g" + Math.random().toString(36).slice(2, 8);
    var pts = poly(c)[0] ? poly(c).map(function (x) { return x.join(" "); }).join(" ") : "";
    var g = '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + col + '" stop-opacity=".16"/><stop offset="1" stop-color="' + col + '" stop-opacity="0"/></linearGradient></defs>';
    for (var k = 0; k <= 3; k++) {
      var v = lo + (hi - lo) * (k + 0.5) / 4, y = Y(v);
      g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="#ececec"/>';
      if (opts.axis !== false) g += '<text x="' + (W - PR + 6) + '" y="' + (y + 4).toFixed(1) + '" font-size="' + FS + '" fill="#6b6b6b">' + S.esc(S.price(it, v)) + "</text>";
    }
    g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + Y(first).toFixed(1) + '" y2="' + Y(first).toFixed(1) + '" stroke="#bdbdbd" stroke-dasharray="3 4"/>';
    g += '<polygon fill="url(#' + gid + ')" points="' + X(0).toFixed(1) + "," + (H - PB) + " " + pts + " " + X(n - 1).toFixed(1) + "," + (H - PB) + '"/>';
    // 볼린저밴드: 기간마다 색이 달라요. 여러 개면 띠를 더 옅게, 가운데 점선은 하나일 때만
    var fo = bbs.length > 1 ? 0.045 : 0.09;
    bbs.forEach(function (bb) {
      var upS = [], dnS = [];
      bb.up.forEach(function (v, i) { if (v != null && bb.dn[i] != null) { upS.push(X(i).toFixed(1) + "," + Y(v).toFixed(1)); dnS.unshift(X(i).toFixed(1) + "," + Y(bb.dn[i]).toFixed(1)); } });
      if (upS.length > 1) g += '<polygon fill="' + bb.col + '" fill-opacity="' + fo + '" points="' + upS.join(" ") + " " + dnS.join(" ") + '"/>';
      [bb.up, bb.dn].forEach(function (a) { poly(a).forEach(function (seg) { g += '<polyline fill="none" stroke="' + bb.col + '" stroke-width="1.4" stroke-opacity=".9" points="' + seg.join(" ") + '"/>'; }); });
      if (bbs.length === 1) poly(bb.mid).forEach(function (seg) { g += '<polyline fill="none" stroke="' + bb.col + '" stroke-width="1.1" stroke-dasharray="2 3" points="' + seg.join(" ") + '"/>'; });
    });
    if (avg) {   // 내 평균단가
      var ya = Y(avg).toFixed(1);
      g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + ya + '" y2="' + ya + '" stroke="#f08c00" stroke-width="1.6" stroke-dasharray="6 3"/>' +
        '<text x="' + (PL + 4) + '" y="' + (ya - 4) + '" font-size="' + Math.round(FS * 0.9) + '" font-weight="800" fill="#c96f00">내 평균단가 ' + S.esc(S.price(it, avg)) + "</text>";
    }
    lines.forEach(function (l) {
      poly(l.v).forEach(function (seg) { g += '<polyline fill="none" stroke="' + l.col + '" stroke-width="1.6"' + (l.dash ? ' stroke-dasharray="' + l.dash + '"' : "") + ' stroke-linejoin="round" points="' + seg.join(" ") + '"/>'; });
    });
    g += '<polyline fill="none" stroke="' + col + '" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" points="' + pts + '"/>';
    var y0 = S.ymd(dates[0]).y, y1 = S.ymd(dates[n - 1]).y, cross2 = y0 !== y1;
    [0, Math.floor((n - 1) / 2), n - 1].forEach(function (i, j) {
      var anchor = j === 0 ? "start" : j === 2 ? "end" : "middle", t = S.ymd(dates[i]);
      var lab = !cross2 ? S.dateTxt(dates[i]) : j === 2 ? t.y + "년 " + t.m + "월 " + t.d + "일" : t.y + "년 " + t.m + "월";
      g += '<text x="' + X(i).toFixed(1) + '" y="' + (H - 5) + '" font-size="' + FS + '" fill="#6b6b6b" text-anchor="' + anchor + '">' + S.esc(lab) + "</text>";
    });
    g += '<circle cx="' + X(n - 1).toFixed(1) + '" cy="' + Y(last).toFixed(1) + '" r="4" fill="' + col + '" stroke="#fff" stroke-width="2"/>';
    g += '<rect class="win" y="' + PT + '" height="' + (H - PT - PB) + '" fill="#111" fill-opacity=".06" style="display:none"/>';
    g += '<rect class="brush" y="' + PT + '" height="' + (H - PT - PB) + '" fill="#111" fill-opacity=".08" stroke="#111" stroke-opacity=".35" style="display:none"/>';
    g += '<g class="cross" style="display:none"><line y1="' + PT + '" y2="' + (H - PB) + '" stroke="#111" stroke-opacity=".45"/><circle r="5" fill="#fff" stroke="' + col + '" stroke-width="2.5"/></g>';
    box.innerHTML = '<div class="chart-in"><svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + S.esc(it.name) + ' 가격 그래프">' + g + "</svg>" + (opts.tip ? '<div class="ctip" hidden></div>' : "") + "</div>";
    var svg = box.querySelector("svg"), cross = svg.querySelector(".cross"), brush = svg.querySelector(".brush"), win = svg.querySelector(".win"), tip = box.querySelector(".ctip");
    var ad = it.dates || [], gi = function (i) { return N0 + z0 + i; };   // 전체 자료에서 몇 번째 날인지
    if (!box._noMenu) {   // 길게 누르기 메뉴, 글자 선택, 끌어서 옮기기를 그래프 안에서만 막아요
      ["contextmenu", "selectstart", "dragstart"].forEach(function (t) { box.addEventListener(t, function (e) { e.preventDefault(); }); });
      box._noMenu = true;
    }
    var out = opts.readout;
    var base = function () {
      if (!out) return;
      var ch = (last / first - 1) * 100;
      out.innerHTML = S.esc(S.dateTxt(dates[0], cross2)) + "부터 " + (z1 < s.closes.length - 1 ? S.esc(S.dateTxt(dates[n - 1], cross2)) + "까지 " : "지금까지 ") + '<b class="' + S.cls(ch) + '">' + S.arrow(ch) + " " + S.pct(ch) + "</b>" +
        ' <span class="mute">· 가장 높을 때 ' + S.esc(S.price(it, Math.max.apply(null, c))) + " · 가장 낮을 때 " + S.esc(S.price(it, Math.min.apply(null, c))) + "</span>";
    };
    base();
    var idx = function (ev) {
      var r = svg.getBoundingClientRect(); if (!r.width) return null;
      var p = ev.touches ? ev.touches[0] : ev;
      var x = (p.clientX - r.left) * W / r.width;
      var i = Math.round((x - PL) / (W - PL - PR) * (n - 1));
      return { i: Math.max(0, Math.min(n - 1, i)), px: p.clientX - r.left, r: r };
    };
    var drag = null;
    var show = function (ev) {
      var q = idx(ev); if (!q) return;
      var i = q.i;
      if (drag) {
        var a = Math.min(drag, i), b = Math.max(drag, i);
        brush.style.display = ""; brush.setAttribute("x", X(a)); brush.setAttribute("width", Math.max(1, X(b) - X(a)));
      }
      if (c[i] == null) return;
      cross.style.display = "";
      cross.querySelector("line").setAttribute("x1", X(i)); cross.querySelector("line").setAttribute("x2", X(i));
      cross.querySelector("circle").setAttribute("cx", X(i)); cross.querySelector("circle").setAttribute("cy", Y(c[i]));
      if (lines.length && win) {   // 가장 짧은 평균선이 어느 날들을 평균 냈는지 옅게 칠해 보여요
        var L0 = lines[0], a0 = Math.max(0, i - L0.len + 1);
        win.style.display = ""; win.setAttribute("x", X(a0)); win.setAttribute("width", Math.max(1, X(i) - X(a0)));
      }
      var ch = (c[i] / first - 1) * 100;
      if (out) out.innerHTML = "<b>" + S.esc(S.dateTxt(dates[i], true)) + "</b> " + S.esc(S.price(it, c[i])) + ' <span class="' + S.cls(ch) + '">(' + S.arrow(ch) + " " + S.pct(ch) + ")</span>";
      if (tip) {
        var prev = i > 0 ? c[i - 1] : null, dd = prev ? (c[i] / prev - 1) * 100 : null;
        var h = '<div class="ct-v num">' + S.esc(S.price(it, c[i])) + "</div>" +
          '<div class="ct-d">' + S.esc(S.dateTxt(dates[i], true)) + "</div>" +
          '<div class="ct-r"><span>그날</span><b class="' + S.cls(dd) + '">' + (dd == null ? "-" : S.arrow(dd) + " " + S.pct(dd)) + "</b></div>" +
          '<div class="ct-r"><span>' + S.esc(S.dateTxt(dates[0], cross2)) + " 대비</span><b class=\"" + S.cls(ch) + '">' + S.arrow(ch) + " " + S.pct(ch) + "</b></div>";
        lines.forEach(function (l) {
          var e = gi(i), b0 = e - l.len + 1;
          var span = b0 >= 0 && ad[b0] ? S.dateTxt(ad[b0]) + "~" + S.dateTxt(ad[e]) + " 평균" : "";
          h += '<div class="ct-r"><span><i style="border-color:' + l.col + (l.dash ? ";border-top-style:dashed" : "") + '"></i>' + l.name + "</span><b>" + (l.v[i] == null ? "-" : S.esc(S.price(it, l.v[i]))) + "</b></div>" +
            (span ? '<div class="ct-s">' + S.esc(span) + "</div>" : "");
        });
        bbs.forEach(function (bb) { if (bb.up[i] != null) h += '<div class="ct-r"><span><i style="border-color:' + bb.col + '"></i>' + bb.n + "일 띠</span><b>" + S.esc(S.price(it, bb.dn[i])) + "~" + S.esc(S.price(it, bb.up[i])) + "</b></div>"; });
        if (avg) { var ar = (c[i] / avg - 1) * 100; h += '<div class="ct-r"><span>내 평균단가 대비</span><b class="' + S.cls(ar) + '">' + S.arrow(ar) + " " + S.pct(ar) + "</b></div>"; }
        tip.innerHTML = h; tip.hidden = false;
        var tw = tip.offsetWidth || 160, left = q.px + 14;
        if (left + tw > q.r.width) left = q.px - tw - 14;
        tip.style.left = Math.max(0, left) + "px";
      }
    };
    var hide = function () { cross.style.display = "none"; if (win) win.style.display = "none"; if (tip) tip.hidden = true; if (!drag) base(); };
    svg.addEventListener("pointermove", show);
    svg.addEventListener("pointerdown", function (ev) {
      if (opts.onZoom && ev.pointerType === "mouse") { var q = idx(ev); if (q) { drag = q.i; svg.setPointerCapture && svg.setPointerCapture(ev.pointerId); } }
      show(ev);
    });
    svg.addEventListener("pointerup", function (ev) {
      if (drag == null) return;
      var q = idx(ev), a = Math.min(drag, q ? q.i : drag), b = Math.max(drag, q ? q.i : drag);
      drag = null; brush.style.display = "none";
      if (b - a >= 3) opts.onZoom([z0 + a, z0 + b]);
    });
    svg.addEventListener("pointerleave", function () { if (drag == null) hide(); });
    svg.addEventListener("touchend", hide);
  };
  // 작은 선 그래프(목록용)
  S.spark = function (it, days, w, h) {
    var s = S.slice(it, days || 21), c = s.closes, n = c.length;
    w = w || 90; h = h || 32;
    if (n < 2) return "";
    var lo = Math.min.apply(null, c), hi = Math.max.apply(null, c); if (hi === lo) hi = lo + 1;
    var pts = c.map(function (v, i) { return (2 + (w - 4) * i / (n - 1)).toFixed(1) + "," + (2 + (h - 4) * (hi - v) / (hi - lo)).toFixed(1); }).join(" ");
    var col = c[n - 1] >= c[0] ? "#e42939" : "#1e6fe8";
    return '<svg class="spark" viewBox="0 0 ' + w + " " + h + '" width="' + w + '" height="' + h + '" aria-hidden="true"><polyline fill="none" stroke="' + col + '" stroke-width="1.8" stroke-linejoin="round" points="' + pts + '"/></svg>';
  };

  /* ---------- 여러 칸 ---------- */
  // 오르내림 막대: 가운데에서 오른쪽(빨강)은 오름, 왼쪽(파랑)은 내림
  S.retBars = function (rows) {
    var mx = Math.max.apply(null, rows.map(function (r) { return Math.abs(r[1] || 0); }).concat([1]));
    return '<div class="rb">' + rows.map(function (r) {
      var v = r[1], w = v == null ? 0 : Math.max(2, Math.abs(v) / mx * 50);
      return '<div class="rb-r"><span class="rb-k">' + r[0] + '</span><span class="rb-t"><i class="rb-0"></i>' +
        (v == null ? "" : '<i class="rb-b ' + (v >= 0 ? "up" : "down") + '" style="' + (v >= 0 ? "left:50%" : "right:50%") + ";width:" + w.toFixed(1) + '%"></i>') +
        '</span><span class="rb-v num ' + S.cls(v) + '">' + (v == null ? "-" : S.arrow(v) + " " + S.pct(Math.abs(v), 1).replace(/^[+−]/, "")) + "</span></div>";
    }).join("") + "</div>";
  };
  S.statsHTML = function (it) {
    var rows = [["1년 최고", it.hi], ["1년 최저", it.lo], ["한 달 평균", it.ma20], ["석 달 평균", it.ma60]];
    return '<h4 class="ev-t">기간별로 얼마나 올랐나</h4>' + S.retBars([["1주일", it.w], ["한 달", it.m], ["석 달", it.m3], ["1년", it.y]]) +
      '<div class="stats" style="margin-top:.6em">' + rows.map(function (r) {
      return '<div class="stat"><span class="k">' + r[0] + '</span><span class="v num">' + S.esc(S.price(it, r[1])) + "</span></div>";
    }).join("") + "</div>";
  };
  // 열 칸 그림: 열 번 중 몇 번
  S.dots = function (p, cls) {
    var k = Math.round((p || 0) * 10), h = "";
    for (var i = 0; i < 10; i++) h += '<i class="' + (i < k ? (cls || "up") : "") + '"></i>';
    return '<span class="dots" role="img" aria-label="열 번 중 ' + k + '번">' + h + "</span>";
  };
  // 동그라미 게이지
  S.ring = function (p, cls, txt) {
    var r = 17, c = 2 * Math.PI * r, v = Math.max(0, Math.min(1, p || 0));
    return '<svg class="ring" viewBox="0 0 44 44" width="52" height="52" aria-hidden="true"><circle cx="22" cy="22" r="' + r + '" fill="none" stroke="#e6e6e6" stroke-width="6"/>' +
      '<circle cx="22" cy="22" r="' + r + '" fill="none" stroke="' + (cls === "down" ? "#1e6fe8" : cls === "ink" ? "#111" : "#e42939") + '" stroke-width="6" stroke-linecap="round" stroke-dasharray="' + (c * v).toFixed(1) + " " + c.toFixed(1) + '" transform="rotate(-90 22 22)"/>' +
      '<text x="22" y="26.5" text-anchor="middle" font-size="12" font-weight="800" fill="#111">' + S.esc(txt) + "</text></svg>";
  };
  // 오른·내린·그대로 비율 막대
  S.splitBar = function (up, dn, flat) {
    var t = up + dn + flat || 1;
    return '<div class="split" aria-hidden="true">' + (up ? '<i class="up" style="flex:' + up + '"></i>' : "") + (flat ? '<i class="fl" style="flex:' + flat + '"></i>' : "") + (dn ? '<i class="down" style="flex:' + dn + '"></i>' : "") + "</div>";
  };
  // 크기 막대가 달린 종목 줄 (오늘 오른/내린/많이 움직인 종목 화면)
  S.moveRows = function (list, href) {
    var mx = Math.max.apply(null, list.map(function (it) { return Math.abs(it.pct); }).concat([0.5]));
    return list.map(function (it) {
      var w = Math.max(3, Math.abs(it.pct) / mx * 100);
      return '<a class="mrow" href="' + href(it) + '" data-c="' + S.esc(it.code) + '"><div class="mrow-t"><b>' + S.esc(it.name) + '</b><span class="num ' + S.cls(it.pct) + '">' + S.arrow(it.pct) + " " + S.pct(Math.abs(it.pct), 2).replace(/^[+−]/, "") + "</span></div>" +
        '<div class="mbar"><i class="' + S.cls(it.pct) + '" style="width:' + w.toFixed(1) + '%"></i></div><small>' + S.esc(S.price(it)) + " · " + S.esc(S.tag(it)) + "</small></a>";
    }).join("");
  };
  // 달러 환율
  S.fxItem = function () {
    var f = S.data && S.data.fx_hist; if (!f || !f.closes || f.closes.length < 2) return null;
    var c = f.closes, n = c.length, at = function (k) { return n > k ? (c[n - 1] / c[n - 1 - k] - 1) * 100 : null; };
    var yr = c.slice(-252);
    return { code: "KRW=X", name: "달러 환율", cur: "KRW", market: "한국", kind: "", dates: f.dates, closes: c, last: c[n - 1], prev: c[n - 2],
      pct: (c[n - 1] / c[n - 2] - 1) * 100, w: at(5), m: at(21), m3: at(63), y: n > 240 ? at(Math.min(252, n - 1)) : null,
      hi: Math.max.apply(null, yr), lo: Math.min.apply(null, yr) };
  };
  S.fxWon = function (v) { return comma(v, 1) + "원"; };
  S.fxHTML = function () {
    var fx = S.fxItem(); if (!fx) return '<p class="empty-note">환율 기록을 아직 받지 못했어요. 다음 업데이트 뒤에 나와요.</p>';
    return '<div class="fx-top"><span class="fx-ic">💵</span><div><div class="sub">1달러는 우리 돈으로</div><div class="fx-v num">' + S.fxWon(fx.last) + '</div><div class="' + S.cls(fx.pct) + '">' + S.arrow(fx.pct) + " 전날보다 " + S.pct(Math.abs(fx.pct), 2).replace(/^[+−]/, "") + "</div></div></div>" +
      '<p class="fx-why">📈 환율이 오르면 같은 미국 주식이라도 원화로 바꾼 값이 커지고, 내리면 작아져요.</p>';
  };
  S.fxStats = function () {
    var fx = S.fxItem(); if (!fx) return "";
    return '<h4 class="ev-t">기간별로 얼마나 올랐나</h4>' + S.retBars([["1주일", fx.w], ["한 달", fx.m], ["석 달", fx.m3], ["1년", fx.y]]) +
      '<div class="stats" style="margin-top:.6em"><div class="stat"><span class="k">1년 최고</span><span class="v num">' + S.fxWon(fx.hi) + '</span></div><div class="stat"><span class="k">1년 최저</span><span class="v num">' + S.fxWon(fx.lo) + "</span></div></div>";
  };
  // 1년 중 지금 위치(0~100)
  S.yearPos = function (it) {
    if (it.hi == null || it.lo == null || it.hi === it.lo) return null;
    return Math.max(0, Math.min(100, (it.last - it.lo) / (it.hi - it.lo) * 100));
  };
  S.rangeHTML = function (it) {
    var p = S.yearPos(it); if (p == null) return "";
    return '<div class="range"><div class="range-bar"><i style="left:' + p.toFixed(1) + '%"></i></div>' +
      '<div class="range-l"><span>1년 최저 ' + S.esc(S.price(it, it.lo)) + "</span><span>최고 " + S.esc(S.price(it, it.hi)) + "</span></div></div>";
  };
  S.newsHTML = function (list, max) {
    list = (list || []).filter(function (n) { return S.safeUrl(n.u); });
    if (max) list = list.slice(0, max);
    if (!list.length) return '<p class="empty-note">최근 2주 동안 모인 뉴스가 없어요.</p>';
    return '<ul class="news">' + list.map(function (n) {
      var meta = [n.s, S.timeAgo(n.d)].filter(Boolean).map(S.esc).join(" · ");
      if (n.tk) {   // 해외 기사: 한국어로 옮긴 제목·요약을 먼저, 원문은 아래 단추로
        var tr = "https://translate.google.com/translate?sl=en&tl=ko&u=" + encodeURIComponent(n.u);
        return '<li class="nx"><div class="t">' + S.esc(n.tk) + "</div>" + (n.sk ? '<div class="sk">' + S.esc(n.sk) + "</div>" : "") +
          '<div class="m">' + meta + ' · 자동 번역</div><div class="nx-a"><a href="' + S.esc(tr) + '" target="_blank" rel="noopener noreferrer">🌐 기사 번역해서 읽기</a>' +
          '<a href="' + S.esc(n.u) + '" target="_blank" rel="noopener noreferrer">원문 보기 ›</a></div>' +
          '<details class="nx-o"><summary>영어 제목 보기</summary><div>' + S.esc(n.t) + "</div></details></li>";
      }
      return '<li><a href="' + S.esc(n.u) + '" target="_blank" rel="noopener noreferrer"><div class="t">' + S.esc(n.t) + '</div><div class="m">' + meta + "</div></a></li>";
    }).join("") + "</ul>";
  };
  /* ---------- 언제 받은 가격인지 ---------- */
  S.syncInfo = function () {
    var d = S.data || {}, t = Date.parse(d.updated_kst || ""); if (isNaN(t)) return null;
    var now = Date.now(), min = Math.round((now - t) / 60000);
    var ago = min < 60 ? Math.max(1, min) + "분 전" : min < 1440 ? Math.round(min / 60) + "시간 전" : Math.round(min / 1440) + "일 전";
    // 장 마감 가격이 나오는 때 (한국 시간): 평일 오후 4시 국내, 화~토 오전 6시 미국. 30분쯤 뒤에 받아 와요.
    var K = 9 * 3600e3, k0 = new Date(now + K); k0.setUTCHours(0, 0, 0, 0);
    var slots = [];
    for (var i = -8; i <= 8; i++) {
      var day = new Date(k0.getTime() + i * 864e5), w = day.getUTCDay(), base = day.getTime() - K;
      if (w >= 2 && w <= 6) slots.push({ t: base + 6 * 3600e3, nm: "미국 장 마감 뒤", h: "아침 7시쯤", i: i, w: w });
      if (w >= 1 && w <= 5) slots.push({ t: base + 16 * 3600e3, nm: "국내 장 마감 뒤", h: "오후 4시 반쯤", i: i, w: w });
    }
    slots.sort(function (x, y) { return x.t - y.t; });
    var past = slots.filter(function (x) { return x.t <= now; }).pop(), fut = slots.filter(function (x) { return x.t > now; })[0];
    var dayNm = function (x) { return x.i === 0 ? "오늘" : x.i === 1 ? "내일" : ["일", "월", "화", "수", "목", "금", "토"][x.w] + "요일"; };
    var next = dayNm(fut) + " " + fut.h + " (" + fut.nm + ")", stale = false;
    if (past && t < past.t) {   // 마지막 장 마감 가격을 아직 못 받음
      if (now - past.t < 4 * 3600e3) next = "곧 받아 와요 (" + past.nm.replace(" 뒤", "") + " 가격)";
      else stale = true;
    }
    return { when: d.updated, ago: ago, next: next, stale: stale };
  };
  S.syncHTML = function (cls) {
    var s2 = S.syncInfo(); if (!s2) return "";
    if (cls === "in-hero") {   // 대시보드 위 카드 안: 한 줄로 짧게
      var hm = String(s2.when).replace(/\(.\)/, "");
      return '<div class="sync in-hero' + (s2.stale ? " stale" : "") + '"><span class="sync-i">' + (s2.stale ? "⚠️" : "🔄") + '</span><div><b>' + S.esc(hm) + " 받음</b> <span>· " + S.esc(s2.ago) + "</span>" +
        '<small>' + (s2.stale ? "늦어지고 있어요 · " : "") + "다음: " + S.esc(s2.next.replace(/\s*\(.*\)$/, "")) + '</small></div><button class="sync-btn" data-act="syncnow">🔄 지금 받기</button></div>';
    }
    return '<div class="sync ' + (cls || "") + (s2.stale ? " stale" : "") + '"><span class="sync-i">' + (s2.stale ? "⚠️" : "🔄") + "</span><div><b>" + S.esc(s2.when) + "에 받은 가격</b> <span>(" + S.esc(s2.ago) + ")</span>" +
      '<small>' + (s2.stale ? "업데이트가 늦어지고 있어요. 조금 뒤 다시 열어 보세요. · " : "") + "다음 업데이트: " + S.esc(s2.next) + '</small></div><button class="sync-btn" data-act="syncnow">🔄 지금 받기</button></div>';
  };
  S.buyFormHTML = function (it) {
    var b = S.buys()[it.code] || {}, u = it.cur === "KRW" ? "원" : "달러", ex = it.cur === "KRW" ? "50,000" : "120.5";
    return '<div class="buy-f"><label>평균단가(1주에 산 값, ' + u + ')<input id="bp" inputmode="decimal" value="' + (b.p || "") + '" placeholder="예: ' + ex + '"></label>' +
      '<label>가진 주 수<input id="bq" inputmode="decimal" value="' + (b.q || "") + '" placeholder="예: 10"></label></div>' +
      '<div class="acts" style="margin-top:0"><button class="btn pri" id="bSave">저장</button><button class="btn" id="bDel">지우기</button></div>' +
      '<div class="stats" id="mine" style="margin-top:.5em"></div>' +
      '<details class="more add-buy"><summary>＋ 더 샀어요 (평균단가 다시 계산)</summary><div class="buy-f" style="margin-top:.5em"><label>이번에 산 값(' + u + ')<input id="bp2" inputmode="decimal" placeholder="예: ' + ex + '"></label>' +
      '<label>이번에 산 주 수<input id="bq2" inputmode="decimal" placeholder="예: 5"></label></div><button class="btn pri block" id="bAdd">평균단가에 더하기</button></details>' +
      '<p class="mute" style="font-size:.8em;margin:.5em 0 0">이 숫자는 이 기기에만 저장되고 밖으로 보내지 않아요.</p>';
  };
  S.bindBuy = function (it, onChange) {
    var num = function (id) { var el = document.getElementById(id); return el ? parseFloat(String(el.value).replace(/,/g, "")) : NaN; };
    var paint = function () { var m = document.getElementById("mine"); if (m) m.innerHTML = S.mineHTML(it); };
    paint();
    var sv = document.getElementById("bSave"), dl = document.getElementById("bDel"), ad = document.getElementById("bAdd");
    if (sv) sv.onclick = function () { var p = num("bp"), q = num("bq"); if (!(p > 0)) { S.toast("평균단가를 넣어 주세요"); return; } S.setBuy(it.code, p, q > 0 ? q : 0); S.toast("저장했어요"); paint(); onChange && onChange(); };
    if (dl) dl.onclick = function () { S.setBuy(it.code, 0, 0); document.getElementById("bp").value = ""; document.getElementById("bq").value = ""; S.toast("지웠어요"); paint(); onChange && onChange(); };
    if (ad) ad.onclick = function () {
      var p = num("bp2"), q = num("bq2"); if (!(p > 0 && q > 0)) { S.toast("산 값과 주 수를 모두 넣어 주세요"); return; }
      S.addBuy(it.code, p, q); var b = S.buys()[it.code];
      document.getElementById("bp").value = b.p; document.getElementById("bq").value = b.q; document.getElementById("bp2").value = ""; document.getElementById("bq2").value = "";
      S.toast("평균단가 " + S.price(it, b.p) + "로 바뀌었어요"); paint(); onChange && onChange();
    };
  };
  S.mineHTML = function (it) {
    var m = S.mine(it); if (!m) return "";
    var s = '<div class="stat"><span class="k">평균단가</span><span class="v num">' + S.esc(S.price(it, m.p)) + "</span></div>" +
      '<div class="stat"><span class="k">평균단가 대비</span><span class="v num ' + S.cls(m.r) + '">' + S.pct(m.r) + "</span></div>";
    if (m.q) {
      s += '<div class="stat"><span class="k">가진 주 수</span><span class="v num">' + S.comma(m.q, m.q % 1 ? 2 : 0) + "주</span></div>";
      s += '<div class="stat"><span class="k">총 구매금액</span><span class="v num">' + S.esc(S.price(it, m.cost)) + (it.cur === "USD" && m.costW != null ? '<small class="mute"> (약 ' + S.esc(S.won(m.costW)) + ")</small>" : "") + "</span></div>";
      s += '<div class="stat"><span class="k">평가 금액</span><span class="v num">' + S.esc(m.valueW != null ? S.won(m.valueW) : S.price(it, m.value)) + "</span></div>";
      s += '<div class="stat"><span class="k">수익</span><span class="v num ' + S.cls(m.gain) + '">' + (m.gain > 0 ? "+" : "") + S.esc(m.gainW != null ? S.won(m.gainW) : S.price(it, m.gain)) + "</span></div>";
    }
    return s;
  };

  /* ---------- 앞으로 예상 (7일, 한 달) ---------- */
  var P = function (v) { return v == null ? "-" : Math.round(v * 100) + "%"; };
  S.P = P;
  var rel = function (it, v) { return it.last ? (v / it.last - 1) * 100 : null; };
  S.bandHTML = function (it, f) {
    var a = f.lo80, b = f.hi80, pad = (b - a) * 0.08, lo = Math.min(a, it.last) - pad, hi = Math.max(b, it.last) + pad;
    var x = function (v) { return ((v - lo) / (hi - lo) * 100).toFixed(1) + "%"; };
    var w = function (u, v) { return ((v - u) / (hi - lo) * 100).toFixed(1) + "%"; };
    var nx = (it.last - lo) / (hi - lo) * 100, al = nx < 18 ? "l" : nx > 82 ? "r" : "c";
    return '<div class="band2" aria-hidden="true"><span class="now-t ' + al + '" style="left:' + x(it.last) + '">지금 ' + S.esc(S.price(it)) + "</span>" +
      '<div class="band"><i class="b80" style="left:' + x(f.lo80) + ";width:" + w(f.lo80, f.hi80) + '"></i>' +
      '<i class="b50" style="left:' + x(f.lo50) + ";width:" + w(f.lo50, f.hi50) + '"></i>' +
      '<i class="now" style="left:' + x(it.last) + '"></i><i class="md" style="left:' + x(f.mid) + '"></i></div><div class="band-n"><span><i></i>보통이면</span><span><b class="k50"></b>좁은 범위</span><span><b class="k80"></b>넓은 범위</span></div></div>';
  };
  function fcWhy(it, f, when) {
    var up = f.n_up != null ? f.n_up : Math.round(f.p_up * f.n), dn = f.n - up;
    return '<details class="fc-d"><summary>📋 ' + when + " 예상의 근거 보기</summary>" +
      '<div class="fcd"><div class="fcd-s"><b>1</b><div><b>비슷했던 때 고르기</b><p>지난 5년에서 지금처럼 <em>' + S.esc((it.fc || {}).state_words || "") + "</em>를 " + comma(f.n, 0) + "번 찾았어요.</p></div></div>" +
      '<div class="fcd-s"><b>2</b><div><b>그 뒤 어떻게 됐는지 세기</b><p>' + comma(f.n, 0) + "번 중 " + when + " 오른 때 <span class=\"up\">" + comma(up, 0) + "번</span>, 내린 때 <span class=\"down\">" + comma(dn, 0) + "번</span>.</p>" + S.splitBar(up, dn, 0) + "</div></div>" +
      '<div class="fcd-s"><b>3</b><div><b>가격 범위 정하기</b><p>그때 움직인 크기를 요즘 이 종목이 흔들리는 크기에 맞춰, 가운데(보통이면)와 좁은·넓은 범위를 잡았어요.</p></div></div>' +
      (f.hit_rate != null ? '<div class="fcd-s"><b>4</b><div><b>지난 2년으로 시험</b><p>이 방법을 지난 2년 ' + comma(f.tries || 0, 0) + "번 그대로 써 봤더니 오르내림을 맞힌 때 <b>" + P(f.hit_rate) + "</b>. 늘 ‘오른다’고만 했다면 " + P(f.always_up_rate) + "였어요." +
        (f.hit_rate - f.always_up_rate < 0.02 ? " 그래서 이 종목에선 오를 확률을 가볍게 보세요." : "") + "</p></div></div>" : "") +
      '<p class="ev-s">출처: 야후 파이낸스 5년 종가로 직접 계산.</p></div></details>';
  }
  function fcBlock(it, f, label, when) {
    var p = Math.round(f.p_up * 100), r = rel(it, f.mid);
    var row = function (cls, name, k, lo, hi, cov) {
      return '<div class="fr"><div class="fr-top"><span class="fr-k"><i class="' + cls + '"></i><b>' + name + '</b></span><span class="fr-v num">' + S.esc(S.price(it, lo)) + "<span>~</span>" + S.esc(S.price(it, hi)) + "</span></div>" +
        '<div class="fr-s">' + S.dots(k / 10, "ink") + "<span>지금과 비슷했던 과거 10번 중 <b>" + k + "번</b>은 " + when + " 가격이 이 사이였어요.</span></div>" +
        (cov != null ? '<div class="fr-c">지난 2년 동안 실제로 이 사이에 들어온 때 <b>' + P(cov) + "</b></div>" : "") + "</div>";
    };
    return '<div class="fc-box">' +
      '<div class="fc-h">' + label + "</div>" +
      '<div class="fc-row"><span class="fc-k">오를 확률</span><span class="fc-p ' + (p >= 50 ? "up" : "down") + '">' + p + "%</span></div>" +
      '<div class="gauge" aria-hidden="true"><i style="width:' + p + '%"></i></div>' +
      '<div class="gauge-l"><span class="up">오름 ' + p + '%</span><span class="down">내림 ' + (100 - p) + "%</span></div>" +
      '<div class="fc-row fc-mid"><span class="fc-k">보통이면</span><span class="fc-m num">' + S.esc(S.price(it, f.mid)) + ' <em class="' + S.cls(r) + '">' + S.pct(r, 1) + "</em></span></div>" +
      S.bandHTML(it, f) +
      '<div class="fr-list">' +
      row("k50", "좁은 범위", 5, f.lo50, f.hi50, f.cov50) +
      row("k80", "넓은 범위", 8, f.lo80, f.hi80, f.cov80) +
      "</div>" + fcWhy(it, f, when) + "</div>";
  }
  S.fcHTML = function (it) {
    var f = it.fc;
    if (it.lite) return '<p class="empty-note">이 종목은 가격과 그래프만 보여 드려요. 앞으로 예상과 뉴스는 자세히 계산하는 종목에만 나와요.</p>';
    if (!f || (!f.d7 && !f.d30)) return '<p class="empty-note">자료가 아직 부족해서 예상을 내지 못했어요.</p>';
    var n = (f.d30 || f.d7).n;
    var h = '<p class="fc-why">' + S.esc(f.state_words) + " 지난 5년 중 지금과 비슷했던 " + comma(n, 0) + "번을 골라, 그 뒤 가격이 어떻게 됐는지 세어 봤어요.</p>";
    h += '<div class="fc-two">' + (f.d7 ? fcBlock(it, f.d7, "7일 뒤 (다음 주)", "7일 뒤") : "") + (f.d30 ? fcBlock(it, f.d30, "한 달 뒤", "한 달 뒤") : "") + "</div>";
    var d = f.d30 || f.d7;
    if (d.hit_rate != null) h += '<div class="fc-hit"><b>오르내림을 맞힌 비율</b> (지난 2년)<div class="fc-hit-g">' +
      (f.d7 ? '<span>7일 <b>' + P(f.d7.hit_rate) + "</b></span>" : "") + (f.d30 ? '<span>한 달 <b>' + P(f.d30.hit_rate) + "</b></span>" : "") + "</div>" +
      '<div class="fc-hit-s">늘 ‘오른다’고만 했다면 7일 ' + P(f.d7 && f.d7.always_up_rate) + ", 한 달 " + P(f.d30 && f.d30.always_up_rate) + "였어요.</div></div>";
    h += '<p class="note">범위를 좁게 잡을수록 빗나가는 때가 많아져서, 실제로 들어온 비율을 함께 보여 드려요. 참고용이고 앞날을 약속하지 않아요.</p>';
    return h;
  };

  /* ---------- 크게 오를 가능성 ---------- */
  S.growthEvidence = function (it) {
    var g = it.g || {}, r = g.ranks || {}, ev = [];
    var top = function (x) { return x == null ? "" : x >= 0.5 ? " · 전체 중 상위 " + Math.max(1, Math.round((1 - x) * 100)) + "%" : " · 전체 중 하위 " + Math.max(1, Math.round(x * 100)) + "%"; };
    var mark = function (x) { return x == null ? "mid" : x >= 0.6 ? "good" : x <= 0.4 ? "bad" : "mid"; };
    if (g.mom != null) ev.push({ key: "mom", k: "1년 흐름", v: S.pct(g.mom * 100, 1), c: S.cls(g.mom), m: mark(r.mom),
      w: "최근 한 달을 뺀 지난 1년 수익률" + top(r.mom) + ". 꾸준히 오른 종목이 그 뒤로도 더 오른 경우가 많다는 연구가 있어요." });
    if (g.ma200 != null) ev.push({ key: "ma200", k: "장기 추세", v: (g.ma200 >= 0 ? "200일 평균보다 " + S.pct(g.ma200 * 100, 1) + " 위" : "200일 평균보다 " + S.pct(Math.abs(g.ma200) * 100, 1).replace(/^[+−]/, "") + " 아래"),
      c: S.cls(g.ma200), m: g.ma200 >= 0 ? "good" : "bad", w: g.ma200 >= 0 ? "길게 보면 오르는 흐름 위에 있어요." : "길게 보면 내리는 흐름이에요." });
    if (g.rev_g != null || g.earn_g != null) {
      var parts = [];
      if (g.rev_g != null) parts.push("매출 " + S.pct(g.rev_g * 100, 0));
      if (g.earn_g != null) parts.push("이익 " + S.pct(g.earn_g * 100, 0));
      ev.push({ key: "fin", k: "실적 성장", v: parts.join(", "), c: S.cls((g.rev_g || 0) + (g.earn_g || 0)), m: mark(r.fin),
        w: "최근 분기를 1년 전 같은 분기와 비교했어요" + top(r.fin) + ". 자료: 야후 파이낸스" });
    }
    if (g.upside != null) ev.push({ key: "upside", k: "전문가 목표가", v: S.price(it, g.target) + " (" + S.pct(g.upside * 100, 0) + ")", c: S.cls(g.upside), m: g.upside_out ? "mid" : mark(r.upside),
      w: "증권사 분석가 " + g.n_an + "명의 평균 목표가" + (g.rec ? ", 의견은 ‘" + g.rec + "’" : "") + (g.upside_out ? ". 지금 가격과 너무 동떨어져 있어서 점수에는 넣지 않았어요" : top(r.upside)) + ". 목표가는 자주 빗나가요." });
    if (g.p_big != null) ev.push({ key: "big", k: "한 달에 10% 넘게 오른 적", v: P(g.p_big), c: "", m: g.p_big > g.base_big + 0.02 ? "good" : g.p_big < g.base_big - 0.02 ? "bad" : "mid",
      w: "지금과 흐름이 비슷했을 때 기준이에요. 이 종목 평소에는 " + P(g.base_big) + "였어요." });
    if (g.mdd != null) {
      var big = g.vol > 0.5 ? "큰 편" : g.vol > 0.28 ? "보통" : "작은 편";
      ev.push({ key: "risk", k: "위험(흔들림)", v: big, c: "", m: g.vol > 0.5 ? "bad" : g.vol > 0.28 ? "mid" : "good",
        w: "지난 1년 가장 높을 때에서 가장 많이 떨어진 폭 " + S.pct(g.mdd * 100, 0) + ". 크게 오를 수 있는 종목은 크게 떨어질 수도 있어요." });
    }
    ev.forEach(function (e) { try { e.d = S.evDetails(it, e.key); } catch (x) { e.d = ""; } });
    return ev;
  };
  S.evHTML = function (ev, max, noDetail) {
    if (max) ev = ev.slice(0, max);
    var ic = { good: "▲", bad: "▼", mid: "•" };
    return '<ul class="ev">' + ev.map(function (e) {
      var head = '<span class="ev-i">' + ic[e.m] + '</span><div class="ev-c"><div class="ev-k">' + S.esc(e.k) + ' <b class="' + e.c + '">' + S.esc(e.v) + '</b></div><div class="ev-w">' + S.esc(e.w) + "</div></div>";
      if (e.d && !noDetail) return '<li class="' + e.m + ' evd"><details><summary>' + head + '<span class="ev-more">근거 보기</span></summary><div class="ev-d">' + e.d + "</div></details></li>";
      return '<li class="' + e.m + '">' + head + "</li>";
    }).join("") + "</ul>";
  };
  // 근거 그림 도우미
  function pctBar(x, label) {   // 117개 중 위치(0~1)
    if (x == null) return "";
    var p = Math.round(x * 100);
    return '<div class="pb"><div class="pb-t"><i style="left:' + p + '%"></i></div><div class="pb-l"><span>낮은 쪽</span><span>' + S.esc(label || "") + '</span><span>높은 쪽</span></div></div>';
  }
  function kv(rows) { return '<div class="kv">' + rows.filter(Boolean).map(function (r) { return "<span>" + r[0] + '</span><b class="num ' + (r[2] || "") + '">' + r[1] + "</b>"; }).join("") + "</div>"; }
  function idx(it, back) { var n = (it.closes || []).length; return n > back ? n - 1 - back : -1; }
  function miniLine(it, from, extra) {   // 작은 그래프: 가격(검정)과 다른 선(회색 점선)
    var c = it.closes.slice(from), n = c.length; if (n < 2) return "";
    var all = c.concat(extra ? extra.slice(from).filter(function (v) { return v != null; }) : []);
    var lo = Math.min.apply(null, all), hi = Math.max.apply(null, all), W = 300, H = 70;
    var P2 = function (arr) { return arr.map(function (v, i) { return v == null ? null : (4 + (W - 8) * i / (n - 1)).toFixed(1) + "," + (4 + (H - 8) * (hi - v) / (hi - lo || 1)).toFixed(1); }).filter(Boolean).join(" "); };
    return '<svg class="mini" viewBox="0 0 ' + W + " " + H + '" preserveAspectRatio="none" aria-hidden="true">' +
      (extra ? '<polyline fill="none" stroke="#9a9a9a" stroke-width="1.6" stroke-dasharray="4 3" points="' + P2(extra.slice(from)) + '"/>' : "") +
      '<polyline fill="none" stroke="#111" stroke-width="1.8" points="' + P2(c) + '"/></svg>';
  }
  S.evDetails = function (it, key) {
    var g = it.g || {}, r = g.ranks || {}, c = it.closes || [], d = it.dates || [], n = c.length, of = g.of || "";
    var dt = function (i) { return i >= 0 && d[i] ? S.dateTxt(d[i], true) : "-"; };
    if (key === "mom") {
      var a = idx(it, 252), b = idx(it, 21);
      return '<p>1년 전 가격과 한 달 전 가격을 견줘요. 바로 지난 한 달은 일부러 빼요(짧게 튄 값을 덜 타게).</p>' +
        kv([["1년 전 (" + dt(a) + ")", a >= 0 ? S.price(it, c[a]) : "-"], ["한 달 전 (" + dt(b) + ")", b >= 0 ? S.price(it, c[b]) : "-"], ["그 사이 변화", S.pct(g.mom * 100, 1), S.cls(g.mom)]]) +
        (a >= 0 ? miniLine(it, a) : "") + pctBar(r.mom, of + "개 종목 중 위치") +
        '<p class="ev-s">출처: 야후 파이낸스 종가. 참고: 지난 1년 동안 많이 오른 종목이 다음 몇 달도 더 오르는 경향(모멘텀)이 여러 연구에서 보였어요. 늘 그런 건 아니에요.</p>';
    }
    if (key === "ma200") {
      var m = n >= 200 ? c.slice(-200).reduce(function (x, y) { return x + y; }, 0) / 200 : null;
      return '<p>지금 가격을 지난 200일(약 10개월) 평균 가격과 견줘요. 평균보다 위면 길게 보면 오르는 흐름이에요.</p>' +
        kv([["지금 가격", S.price(it, it.last)], ["200일 평균", m == null ? "-" : S.price(it, m)], ["차이", S.pct(g.ma200 * 100, 1), S.cls(g.ma200)]]) +
        (m != null ? miniLine(it, n - 200, c.map(function () { return m; })) + '<div class="mini-k"><i class="ln"></i>지난 200일 가격 <i class="ln dash"></i>200일 평균 높이</div>' : "") +
        pctBar(r.ma200, of + "개 종목 중 위치") + '<p class="ev-s">출처: 야후 파이낸스 종가로 직접 계산.</p>';
    }
    if (key === "fin") {
      return '<p>가장 최근 분기의 매출과 이익을 1년 전 같은 분기와 견줘요.' + (g.mrq ? " 최근 분기: " + S.esc(g.mrq.slice(0, 4) + "년 " + (+g.mrq.slice(5, 7))) + "월에 끝난 분기." : "") + "</p>" +
        kv([g.rev_g != null ? ["매출이 늘어난 정도", S.pct(g.rev_g * 100, 0), S.cls(g.rev_g)] : null, g.earn_g != null ? ["이익이 늘어난 정도", S.pct(g.earn_g * 100, 0), S.cls(g.earn_g)] : null]) +
        S.retBars([g.rev_g != null ? ["매출", Math.max(-100, Math.min(300, g.rev_g * 100))] : null, g.earn_g != null ? ["이익", Math.max(-100, Math.min(300, g.earn_g * 100))] : null].filter(Boolean)) +
        pctBar(r.fin, of + "개 종목 중 위치") + '<p class="ev-s">출처: 야후 파이낸스 기업 정보(회사가 낸 실적 발표 기준). 한 분기 숫자라 크게 흔들릴 수 있어요.</p>';
    }
    if (key === "upside") {
      var lo = g.t_lo, hi = g.t_hi, tg = g.target, last = it.last, h = "";
      if (lo != null && hi != null && hi > lo) {
        var mn = Math.min(lo, last), mx = Math.max(hi, last), X = function (v) { return ((v - mn) / (mx - mn) * 100).toFixed(1) + "%"; };
        h = '<div class="tgt"><div class="tgt-t"><i class="rg" style="left:' + X(lo) + ";width:" + ((hi - lo) / (mx - mn) * 100).toFixed(1) + '%"></i><i class="mean" style="left:' + X(tg) + '"></i><i class="now" style="left:' + X(last) + '"></i></div>' +
          '<div class="tgt-l"><span>가장 낮은 목표 ' + S.esc(S.price(it, lo)) + "</span><span>가장 높은 목표 " + S.esc(S.price(it, hi)) + '</span></div><div class="mini-k"><i class="dot now"></i>지금 가격 <i class="dot mean"></i>평균 목표가</div></div>';
      }
      return '<p>증권사 분석가들이 1년 안쪽으로 내다본 목표 가격의 평균이에요.</p>' +
        kv([["분석가 수", g.n_an + "명"], ["의견", g.rec || "-"], ["평균 목표가", S.price(it, tg)], ["지금보다", S.pct(g.upside * 100, 0), S.cls(g.upside)]]) + h +
        pctBar(g.upside_out ? null : r.upside, of + "개 종목 중 위치") + '<p class="ev-s">출처: 야후 파이낸스 분석가 의견 모음. 목표가는 자주 빗나가고, 오른 뒤에야 따라 올리는 일도 많아요.</p>';
    }
    if (key === "big") {
      var f = (it.fc || {}).d30 || {}, k = f.n ? Math.round(g.p_big * f.n) : null;
      return '<p>지난 5년 중 지금과 흐름이 비슷했던 날들 뒤로, 한 달 안에 10% 넘게 오른 적이 얼마나 있었는지 셌어요.</p>' +
        kv([["비슷했던 때", f.n ? f.n + "번" : "-"], ["그중 10% 넘게 오른 때", k != null ? k + "번" : "-"], ["비율", P(g.p_big)], ["이 종목 평소 비율", P(g.base_big)]]) +
        '<div class="cmp"><div><span>지금과 비슷할 때</span>' + S.dots(g.p_big, "up") + "</div><div><span>평소</span>" + S.dots(g.base_big, "ink") + "</div></div>" +
        '<p class="ev-s">출처: 야후 파이낸스 5년 종가로 직접 계산. 점 하나가 열 번 중 한 번이에요.</p>';
    }
    if (key === "risk") {
      var y = c.slice(-252), off = n - y.length, pk = 0, best = 0, pi = 0, ti = 0;
      for (var i = 0; i < y.length; i++) { if (y[i] > y[pk]) pk = i; var dd = y[i] / y[pk] - 1; if (dd < best) { best = dd; pi = pk; ti = i; } }
      var daily = g.vol != null ? g.vol / Math.sqrt(252) * 100 : null;
      return '<p>지난 1년 동안 얼마나 크게 흔들렸는지 봐요.</p>' +
        kv([["가장 높았던 때", dt(off + pi) + " " + S.price(it, y[pi])], ["그 뒤 가장 낮았던 때", dt(off + ti) + " " + S.price(it, y[ti])], ["가장 크게 떨어진 폭", S.pct(best * 100, 0), "down"], ["하루에 보통 움직이는 폭", daily == null ? "-" : "±" + daily.toFixed(1) + "%"]]) +
        miniLine(it, off) + '<p class="ev-s">출처: 야후 파이낸스 종가로 직접 계산. 하루 ±2%보다 크면 흔들림이 큰 편이에요.</p>';
    }
    return "";
  };
  S.gradeCls = function (g) { return g === "높은 편" ? "up" : g === "낮은 편" ? "down" : "flat"; };
  S.growthHTML = function (it) {
    var g = it.g;
    if (!g || g.score == null) return '<p class="empty-note">자료가 부족해서 아직 따져 보지 못했어요.</p>';
    return '<div class="gr-head"><div><div class="sub">크게 오를 가능성</div><div class="gr-grade ' + S.gradeCls(g.grade) + '">' + S.esc(g.grade) + "</div></div>" +
      '<div class="gr-score"><b class="num">' + g.score + '</b><span>점</span><div class="mute">' + g.of + "개 중 " + g.rank + "위</div></div></div>" +
      '<div class="gauge g-score" aria-hidden="true"><i style="width:' + g.score + '%"></i></div>' +
      '<div class="g-scale"><span class="' + (g.grade === "낮은 편" ? "on" : "") + '">낮은 편</span><span class="' + (g.grade === "보통" ? "on" : "") + '">보통</span><span class="' + (g.grade === "높은 편" ? "on" : "") + '">높은 편</span></div>' +
      '<h4 class="ev-t">근거</h4>' + S.evHTML(S.growthEvidence(it)) +
      '<p class="note">점수는 1년 흐름, 장기 추세, 실적 성장, 전문가 목표가를 전체 ' + g.of + "개 종목과 비교한 순위를 평균 낸 거예요. 실적과 목표가는 지금 값만 있어 지난 기록으로 시험하지 못했어요. 참고용이고 투자 권유가 아니에요.</p>";
  };

  /* ---------- 기간별 추천 ---------- */
  S.PICK_TABS = [["d7", "7일"], ["d30", "30일"], ["y1", "1년"], ["y10", "10년"], ["y20", "20년"]];
  var won = function (v) { return v == null ? "-" : comma(Math.round(v / 1e4), 0) + "만원"; };
  S.wonShort = won;
  function btBox(b, H, title) {
    if (!b) return '<div class="bt"><p class="sub">지난 기록이 부족해서 아직 시험하지 못했어요.</p></div>';
    var lagged = b.avg_pick < b.avg_univ && (b.money_pick == null || b.money_pick < b.money_univ * 0.9);
    var verdict = b.win >= 0.55 && b.avg_pick > b.avg_univ ? ["good", "전체 평균보다 나은 때가 많았어요."] :
      b.win <= 0.45 || lagged ? ["bad", "전체 종목을 고루 산 것보다 못했어요. 가볍게 참고만 하세요."] : ["mid", "전체 평균과 비슷했어요. 큰 기대는 하지 않는 게 좋아요."];
    var h = '<div class="bt"><div class="bt-t">' + title + "</div>" +
      '<div class="bt-v ' + verdict[0] + '">' + verdict[1] + "</div>" +
      '<div class="stats">' +
      '<div class="stat"><span class="k">고른 5종목 평균</span><span class="v num ' + S.cls(b.avg_pick) + '">' + S.pct(b.avg_pick * 100, 1) + "</span></div>" +
      '<div class="stat"><span class="k">전체 종목 평균</span><span class="v num ' + S.cls(b.avg_univ) + '">' + S.pct(b.avg_univ * 100, 1) + "</span></div>" +
      '<div class="stat"><span class="k">평균보다 잘한 때</span><span class="v num">' + P(b.win) + "</span></div>" +
      '<div class="stat"><span class="k">오른 때</span><span class="v num">' + P(b.up) + "</span></div>";
    if (b.money_pick != null) h += '<div class="stat"><span class="k">100만원을 계속 굴렸다면</span><span class="v num ' + S.cls(b.money_pick - 1e6) + '">' + won(b.money_pick) + "</span></div>" +
      '<div class="stat"><span class="k">전체 평균으로 굴렸다면</span><span class="v num ' + S.cls(b.money_univ - 1e6) + '">' + won(b.money_univ) + "</span></div>";
    h += "</div><p class=\"note\">" + S.esc(b.from.replace(/-/g, ".")) + "부터 " + S.esc(b.to.replace(/-/g, ".")) + "까지 " + b.periods + "번 골라 본 결과예요. 지금 목록에 남아 있는 종목만으로 시험해서 실제보다 좋게 나올 수 있어요.</p></div>";
    return h;
  }
  function pickRow(it, rank, right, body) {
    return '<a class="pk" href="#/s/' + encodeURIComponent(it.code) + '" data-c="' + S.esc(it.code) + '">' +
      '<div class="pk-top"><span class="pk-n">' + rank + '</span><div class="pk-nm"><b>' + S.esc(it.name) + "</b><small>" + S.esc(S.tag(it)) + " · " + S.esc(S.price(it)) + "</small></div>" + right + "</div>" + body + "</a>";
  }
  S.picksHTML = function (key) {
    var d = S.data, h = '<div class="warn">참고용 예측이에요. 투자 권유가 아니고, 앞날을 약속하지 않아요.' + (key === "y10" || key === "y20" ? " 특히 10년, 20년은 그동안 무슨 일이 생길지 몰라 불확실성이 아주 커요." : "") + "</div>";
    if (key === "d7" || key === "d30") {
      var days = key === "d7" ? 7 : 30, list = (d.picks || {})[key] || [];
      h += '<p class="sub pk-why">지난 5년 중 지금과 흐름이 비슷했던 때, ' + days + "일 뒤 오른 비율이 가장 높았던 종목이에요. 3배 ETF처럼 위험이 아주 큰 종목은 뺐어요.</p>";
      h += '<div class="pk-list">' + list.map(function (p, i) {
        var it = S.byCode[p.code]; if (!it) return "";
        var right = '<div class="pk-r pk-ring">' + S.ring(p.p_up, "up", P(p.p_up)) + '<small>오른 비율</small></div>';
        var r = rel(it, p.mid);
        var body = '<div class="pk-b">보통이면 <b>' + S.esc(S.price(it, p.mid)) + '</b> <span class="' + S.cls(r) + '">' + S.pct(r, 1) + "</span> · 좁은 범위(과거 10번 중 5번) " + S.esc(S.price(it, p.lo50)) + " ~ " + S.esc(S.price(it, p.hi50)) + "</div>" +
          '<div class="pk-dots">' + S.dots(p.p_up) + '<span>열 번이면 ' + Math.round(p.p_up * 10) + "번꼴로 올랐어요</span></div>" +
          '<div class="pk-e">근거: 비슷한 흐름 ' + comma(p.n, 0) + "번 중 " + Math.round(p.p_up * p.n) + "번 올랐어요. 이 방법이 이 종목에서 지난 2년 오르내림을 맞힌 비율 " + P(p.hit) + " (늘 ‘오른다’고만 했다면 " + P(p.always) + ")</div>";
        return pickRow(it, i + 1, right, body);
      }).join("") + "</div>";
      h += btBox((d.bt || {})[key], days, "이 방법을 지난 2년에 그대로 써 봤다면 (" + days + "일마다 5종목)");
    } else if (key === "y1") {
      var l1 = (d.picks || {}).y1 || [];
      h += '<p class="sub pk-why">1년 흐름, 장기 추세, 실적 성장, 전문가 목표가를 합친 ‘크게 오를 가능성’ 점수가 높은 종목이에요. ETF와 3배 ETF는 뺐어요.</p>';
      h += '<div class="pk-list">' + l1.map(function (p, i) {
        var it = S.byCode[p.code]; if (!it) return "";
        var right = '<div class="pk-r pk-ring">' + S.ring(p.score / 100, "ink", p.score + "점") + '<small>' + S.esc(it.g.grade) + "</small></div>";
        return pickRow(it, i + 1, right, '<div class="pk-e">' + S.evHTML(S.growthEvidence(it), 4) + "</div>");
      }).join("") + "</div>";
      h += btBox((d.bt || {}).y1, 365, "가격으로 만든 점수(1년 흐름+장기 추세)만으로 지난 기록을 시험해 보면 (매달 5종목을 1년)");
    } else {
      var yk = key, yrs = key === "y10" ? 10 : 20;
      var L = (d.long || []).filter(function (g) { return g[yk] && g[yk].rank; }).sort(function (a, b) { return a[yk].rank - b[yk].rank; });
      h += '<p class="sub pk-why">' + yrs + "년 뒤 한 종목이 어떻게 될지는 셀 근거가 부족해요. 그래서 여러 기업에 나눠 투자하는 지수와 ETF를 지난 수십 년 기록으로 봤어요. 아무 달에 사서 " + yrs + "년 들고 있었다면 어땠는지 센 숫자예요.</p>";
      h += L.length ? '<div class="pk-list">' + L.map(function (g, i) {
        var s = g[yk], names = g.codes.map(function (c) { return S.byCode[c] ? S.byCode[c].name : c; }).join(", ");
        var first = S.byCode[g.codes[0]];
        var right = '<div class="pk-r"><b class="' + S.cls(s.med) + '">' + S.pct(s.med * 100, 1) + '</b><small>1년에 보통</small></div>';
        var mm = Math.max(s.med_money, s.worst_money, 1e6);
        var mbar = function (lab, v) { return '<div class="mm"><span>' + lab + '</span><span class="mm-t"><i class="mm-0" style="left:' + (1e6 / mm * 100).toFixed(1) + '%"></i><i class="mm-b ' + (v >= 1e6 ? "up" : "down") + '" style="width:' + (v / mm * 100).toFixed(1) + '%"></i></span><b class="num">' + won(v) + "</b></div>"; };
        var body = '<div class="pk-b">100만원을 ' + yrs + '년 넣어 두면</div>' + mbar("보통", s.med_money) + mbar("가장 나쁠 때", s.worst_money) + '<div class="mm-n">세로 선이 처음 넣은 100만원이에요.</div>' +
          '<div class="pk-e">근거: ' + s.since + "년부터 " + comma(s.windows, 0) + "번(달마다) 따져 보니 1년에 가장 나빴을 때 " + S.pct(s.worst * 100, 1) + ", 가장 좋았을 때 " + S.pct(s.best * 100, 1) + ", 손해로 끝난 때 " + P(s.loss) + "." +
          (g.divs ? "" : " 배당은 빼고 셌어요(실제 ETF는 배당만큼 조금 더 좋아요).") + (s.windows < 120 ? " 기록이 짧아서 크게 나빴던 시기를 다 겪지 않은 숫자예요." : "") + " 살 수 있는 종목: " + S.esc(names) + "</div>";
        return '<a class="pk" href="#/s/' + encodeURIComponent(g.codes[0]) + '" data-c="' + S.esc(g.codes[0]) + '"><div class="pk-top"><span class="pk-n">' + (i + 1) + '</span><div class="pk-nm"><b>' + S.esc(g.label) + "</b><small>" + S.esc(names) + "</small></div>" + right + "</div>" + body + "</a>";
      }).join("") + "</div>" : '<p class="empty-note">긴 기록을 아직 받지 못했어요.</p>';
      h += '<p class="note">3배 ETF는 오래 들고 있으면 크게 줄어들 수 있어서 넣지 않았어요. 안전한 쪽을 원하시면 ‘가장 나빴을 때’ 숫자를 먼저 보세요.</p>';
    }
    return h;
  };

  /* ---------- 모의 투자 ---------- */
  S.sim = null;
  S.loadSim = function () {
    return fetch("sim.json?t=" + Date.now(), { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(function (d) { S.sim = d; return d; });
  };
  function mdK(iso) { var p = String(iso).split("-"); return +p[1] + "월 " + +p[2] + "일"; }
  S.mdK = mdK;
  function todayK() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
  function where(v, lo, hi) { return v == null || lo == null || hi == null ? "" : v < lo ? "아래" : v > hi ? "위" : "안"; }

  // 추천 종목 하나를 고른 이유 (그날 적어 둔 근거)
  function pickWhy(e, p) {
    var it = { cur: p.cur, last: p.price }, days = e.days || (e.h === "d7" ? 7 : 30), L = [];
    var to = e.done ? p.exit : p.now;
    if (p.n) L.push(["good", "비슷한 흐름 " + comma(p.n, 0) + "번 중 " + Math.round(p.p_up * p.n) + "번(" + P(p.p_up) + ") " + days + "일 뒤 올랐어요.",
      "지난 5년 가격에서 추천한 날과 오르내림이 비슷했던 때를 모아 센 숫자예요."]);
    else L.push(["good", "비슷한 흐름일 때 " + days + "일 뒤 오른 비율 " + P(p.p_up) + "로 높은 편이었어요.", "이 날은 자세한 근거를 적기 전이라 오른 비율만 남아 있어요. 다음 기록부터는 근거를 함께 적어요."]);
    if (p.mid != null) {
      var w = where(to, p.lo50, p.hi50);
      L.push(["mid", "그때 예상은 보통 " + S.price(it, p.mid) + "(" + S.pct((p.mid / p.price - 1) * 100, 1) + ")이고, 좁은 범위(비슷했던 과거 10번 중 5번)는 " + S.price(it, p.lo50) + " ~ " + S.price(it, p.hi50) + " 사이로 봤어요.",
        w ? (e.done ? "채점 때" : "지금") + " 가격 " + S.price(it, to) + "은 이 범위 " + w + "에 있어요." : ""]);
    }
    if (p.hit != null) {
      var better = p.always == null || p.hit > p.always + 0.02;
      L.push([better ? "good" : "bad", "이 방법이 이 종목의 지난 2년 오르내림을 맞힌 비율 " + P(p.hit) + (p.always != null ? " (늘 ‘오른다’고만 했다면 " + P(p.always) + ")" : "") + ".",
        better ? "그냥 ‘오른다’고 하는 것보다는 잘 맞혔어요." : "그냥 ‘오른다’고 하는 것보다 낫지 않았어요. 가볍게 보세요."]);
    }
    if (p.score != null) L.push([p.score >= 60 ? "good" : p.score <= 40 ? "bad" : "mid", "그날 크게 오를 가능성 점수 " + p.score + "점(" + (p.grade || "") + ").", "1년 흐름, 장기 추세, 실적, 전문가 목표가를 전체 종목과 비교한 점수예요."]);
    if (p.p_big != null) L.push([p.p_big > (p.base_big || 0) + 0.02 ? "good" : "mid", "한 달에 10% 넘게 오른 적: 비슷한 흐름 때 " + P(p.p_big) + ", 평소 " + P(p.base_big) + ".", ""]);
    var ic = { good: "▲", bad: "▼", mid: "•" };
    return '<ul class="ev">' + L.map(function (x) {
      return '<li class="' + x[0] + '"><span class="ev-i">' + ic[x[0]] + '</span><div><div class="ev-k">' + S.esc(x[1]) + "</div>" + (x[2] ? '<div class="ev-w">' + S.esc(x[2]) + "</div>" : "") + "</div></li>";
    }).join("") + '</ul><a class="sp-go" href="#/s/' + encodeURIComponent(p.code) + '" data-c="' + S.esc(p.code) + '">이 종목 자세히 보기 ›</a>';
  }

  S.simRecHTML = function () {
    var sm = S.sim, d = S.data;
    if (!sm && S.simLoading) return '<p class="loading">추천 기록을 불러오는 중이에요…</p>';
    if (!sm) return '<p class="empty-note">추천 기록을 불러오지 못했어요. 잠시 뒤 다시 열어 주세요. 아래 ‘내가 직접’은 그대로 쓸 수 있어요.</p>';
    var h = '<div class="warn">실제 돈은 오가지 않아요. 날마다 7일·30일 추천 5종목을 그날 가격으로 적어 두고, 기간이 지나면 실제 가격과 비교해요. 추천마다 100만원을 5종목에 똑같이 나눠 넣었다고 쳐요.</div>';
    var bt = d && d.bt || {};
    var mm = function (b, n) { return b && b.money_pick != null ? n + " 추천대로는 " + won(b.money_pick) + "(전체 종목을 고루 샀다면 " + won(b.money_univ) + ")" : ""; };
    h += '<div class="card why"><h3>이 종목들을 고른 이유</h3><ul class="why-l">' +
      "<li>지난 5년 가격에서 지금과 오르내림이 비슷했던 날들을 찾아, 그 뒤 7일·30일 동안 오른 비율이 가장 높았던 5종목을 골라요.</li>" +
      "<li>3배 ETF처럼 위험이 아주 큰 종목은 뺐어요.</li>" +
      "<li>정해진 규칙으로 계산해요. Claude가 날마다 마음대로 고르는 게 아니에요.</li>" +
      ((bt.d7 || bt.d30) ? "<li>지난 2년 기록으로 시험해 보니 100만원이 " + [mm(bt.d7, "7일"), mm(bt.d30, "30일")].filter(Boolean).join(", ") + "이 됐어요." +
        ([bt.d7, bt.d30].every(function (b) { return !b || b.money_pick < b.money_univ; }) ? " 짧은 기간 추천은 지금까지 고루 사는 것보다 못했으니 가볍게 보세요." : "") + "</li>" : "") +
      "</ul><p class=\"sub\">아래 기록에서 종목 이름을 누르면 그 종목을 고른 이유와 숫자가 나와요.</p></div>";
    h += '<div class="sim-sum">' + [["d7", "7일 추천"], ["d30", "30일 추천"]].map(function (x) {
      var s = (sm.sum || {})[x[0]] || { done: 0, open: 0 };
      var open = sm.entries.filter(function (e) { return e.h === x[0] && !e.done; });
      var next = open.length ? open[open.length - 1].due : null;
      if (!s.done) return '<div class="card sim-k"><div class="l">' + x[1] + '</div><div class="v mute">채점 전</div><div class="s">기록 ' + s.open + "번 진행 중" + (next ? " · 첫 채점 " + S.esc(mdK(next)) : "") + "</div></div>";
      return '<div class="card sim-k"><div class="l">' + x[1] + " · 채점 " + s.done + '번</div><div class="v ' + S.cls(s.avg) + '">' + S.pct(s.avg * 100, 1) + '</div><div class="s">100만원 → 평균 ' + won(s.money) + " · 오른 때 " + P(s.up) +
        (s.win != null ? " · 전체 평균(" + S.pct(s.avg_univ * 100, 1) + ")보다 잘한 때 " + P(s.win) : "") + "</div></div>";
    }).join("") + "</div>";
    var es = sm.entries.slice(0, 40);
    h += '<h3 class="sim-h">추천 기록</h3>';
    h += es.length ? es.map(function (e) {
      var st = e.done ? '<span class="tag done">채점 끝</span>' : '<span class="tag wait">' + S.esc(mdK(e.due)) + " 채점</span>";
      var r = e.done ? e.ret : e.ret_now;
      var head = '<div class="se-h"><div><b>' + mdK(e.date) + " · " + (e.h === "d7" ? "7일" : "30일") + " 추천</b> " + st + '</div><div class="num ' + S.cls(r) + '"><b>' + S.pct(r == null ? null : r * 100, 1) + '</b><small class="mute"> · 100만원 → ' + won(r == null ? null : 1e6 * (1 + r)) + "</small></div></div>";
      var rows = e.picks.map(function (p) {
        var it = { cur: p.cur, last: p.price }, rr = e.done ? p.ret : p.ret_now, to = e.done ? p.exit : p.now;
        return '<details class="sp"><summary><span class="sp-nm">' + S.esc(p.name) + '</span><span class="num">' + S.esc(S.price(it, p.price)) + '</span><span class="num">' + S.esc(to == null ? "-" : S.price(it, to)) + '</span><span class="num ' + S.cls(rr) + '">' + S.pct(rr == null ? null : rr * 100, 1) + "</span></summary>" +
          '<div class="sp-b">' + pickWhy(e, p) + "</div></details>";
      }).join("");
      return '<div class="card se">' + head + '<div class="sp-hd"><span>종목 (누르면 이유)</span><span>추천 때</span><span>' + (e.done ? "채점 때" : "지금") + "</span><span>수익률</span></div>" + rows +
        (e.done && e.ret_univ != null ? '<div class="se-f">같은 기간 전체 종목 평균 <span class="' + S.cls(e.ret_univ) + '">' + S.pct(e.ret_univ * 100, 1) + "</span> · " + (e.ret > e.ret_univ ? "평균보다 잘했어요" : "평균보다 못했어요") + "</div>" : "") + "</div>";
    }).join("") : '<p class="empty-note">아직 기록이 없어요. 다음 업데이트부터 쌓여요.</p>';
    return h;
  };
  S.simHTML = S.simRecHTML;

  /* 내가 직접 하는 모의 투자 (이 기기에만 저장) */
  S.trades = function () { var t = S.get("myTrades", []); return Array.isArray(t) ? t : []; };
  function tradeVal(t) {
    var it = S.byCode[t.code], fxNow = t.cur === "USD" ? (it && it.fx) || t.fx : 1;
    var px = t.sold ? t.sold.price : it && !it.error ? it.last : null, fx = t.sold ? t.sold.fx : fxNow;
    if (px == null || !t.price) return null;
    return t.amt * (px / t.price) * ((fx || 1) / (t.fx || 1));
  }
  function recOn(day) {
    var sm = S.sim; if (!sm) return null;
    var e = sm.entries.filter(function (x) { return x.h === "d30" && x.date === day; })[0];
    if (!e) return null;
    var r = e.done ? e.ret : e.ret_now;
    return r == null ? null : r;
  }
  S.simMineHTML = function (buyCode) {
    var ts = S.trades(), h = '<div class="warn">실제 돈은 오가지 않아요. 종목과 금액을 골라 오늘 가격으로 사 본 것처럼 적어 두면, 날마다 지금 가격으로 얼마가 됐는지 보여 드려요. 이 기기에만 저장돼요.</div>';
    var inv = 0, val = 0, n = 0;
    ts.forEach(function (t) { var v = tradeVal(t); if (v != null) { inv += t.amt; val += v; n++; } });
    if (n) {
      var r = val / inv - 1;
      h += '<div class="card my-sum"><div class="l">내 모의 투자 ' + ts.length + "건</div>" +
        '<div class="my-v num ' + S.cls(r) + '">' + S.won(val) + ' <small>' + S.pct(r * 100, 1) + "</small></div>" +
        '<div class="s">넣은 돈 ' + S.won(inv) + " · " + (val >= inv ? "번 돈 " : "잃은 돈 ") + S.won(Math.abs(val - inv)) + "</div></div>";
    }
    var my = S.myList(), others = S.items.filter(function (it) { return !it.error && my.indexOf(it.code) < 0; }).sort(function (a, b) { return a.name.localeCompare(b.name, "ko"); });
    var opt = function (it) { return '<option value="' + S.esc(it.code) + '"' + (it.code === buyCode ? " selected" : "") + ">" + S.esc(it.name) + "</option>"; };
    var open = !!buyCode || !ts.length;
    h += '<details class="card buy"' + (open ? " open" : "") + '><summary class="btn pri block">＋ 모의로 사 보기</summary><div class="buy-b">' +
      '<label class="fl">어떤 종목을 살까요?<select id="tCode"><optgroup label="내 종목">' + my.map(function (c) { return S.byCode[c] && !S.byCode[c].error ? opt(S.byCode[c]) : ""; }).join("") + '</optgroup><optgroup label="다른 종목">' + others.map(opt).join("") + "</optgroup></select></label>" +
      '<div class="fl-p" id="tNow"></div>' +
      '<label class="fl">얼마를 넣을까요? (만원)<input id="tAmt" type="number" inputmode="numeric" min="1" step="1" value="100"></label>' +
      '<div class="chips2" id="tChips"><button type="button" data-v="10">10만원</button><button type="button" data-v="50">50만원</button><button type="button" data-v="100">100만원</button><button type="button" data-v="500">500만원</button></div>' +
      '<button class="btn pri block" id="tBuy" type="button">오늘 가격으로 사 보기</button>' +
      '<p class="note">가격은 화면에 보이는 가장 최근 가격으로 적어요. 미국 주식은 그날 환율로 원화로 바꿔 계산해요.</p></div></details>';
    h += '<h3 class="sim-h">내 기록</h3>';
    h += ts.length ? ts.slice().reverse().map(function (t) {
      var it = S.byCode[t.code], v = tradeVal(t), r = v == null ? null : v / t.amt - 1, info = { cur: t.cur, last: t.price };
      var nowPx = t.sold ? t.sold.price : it && !it.error ? it.last : null, rc = recOn(t.date);
      return '<div class="card tr"><div class="se-h"><div><b>' + S.esc(t.name) + "</b> " + (t.sold ? '<span class="tag done">' + S.esc(mdK(t.sold.date)) + " 팔았음</span>" : '<span class="tag wait">갖고 있음</span>') +
        '</div><div class="num ' + S.cls(r) + '"><b>' + S.pct(r == null ? null : r * 100, 1) + "</b></div></div>" +
        '<div class="tr-g"><span>산 날</span><b>' + S.esc(mdK(t.date)) + "</b><span>산 가격</span><b class=\"num\">" + S.esc(S.price(info, t.price)) + "</b>" +
        "<span>" + (t.sold ? "판 가격" : "지금 가격") + '</span><b class="num">' + S.esc(nowPx == null ? "-" : S.price(info, nowPx)) + "</b>" +
        '<span>넣은 돈 → 지금</span><b class="num">' + S.won(t.amt) + " → <span class=\"" + S.cls(r) + '">' + S.won(v) + "</span></b></div>" +
        (rc != null ? '<div class="se-f">같은 날 Claude 30일 추천은 ' + (t.sold ? "" : "지금 ") + '<span class="' + S.cls(rc) + '">' + S.pct(rc * 100, 1) + "</span></div>" : "") +
        '<div class="tr-a">' + (t.sold ? "" : '<button class="btn" data-sell="' + t.id + '">지금 가격으로 팔아 보기</button>') + '<button class="btn danger" data-del="' + t.id + '">기록 지우기</button></div></div>';
    }).join("") : '<p class="empty-note">아직 기록이 없어요. 위에서 종목과 금액을 골라 사 보세요.</p>';
    return h;
  };

  // 화면에 붙이기: 아래쪽 단추로 ‘Claude 추천’과 ‘내가 직접’을 바꿔 봐요
  S.simMount = function (el, head, buyCode) {
    var mode = buyCode ? "mine" : S.get("simMode", "rec");
    var draw = function () {
      el.innerHTML = (head || "") + '<div class="sim-wrap">' + (mode === "rec" ? S.simRecHTML() : S.simMineHTML(buyCode)) + "</div>" +
        '<div class="sim-bar" role="tablist"><button role="tab" data-m="rec"' + (mode === "rec" ? ' class="on" aria-selected="true"' : "") + '>🤖 Claude 추천</button>' +
        '<button role="tab" data-m="mine"' + (mode === "mine" ? ' class="on" aria-selected="true"' : "") + ">🙋 내가 직접</button></div>";
      if (mode === "mine") showNow();
    };
    var showNow = function () {
      var s = el.querySelector("#tCode"), out = el.querySelector("#tNow"); if (!s || !out) return;
      var it = S.byCode[s.value];
      out.innerHTML = it ? "지금 가격 <b>" + S.esc(S.price(it)) + "</b>" + (S.inWon(it) ? " (약 " + S.esc(S.inWon(it)) + ")" : "") + ' · <span class="mute">' + S.esc(it.when || "") + " 기준</span>" : "";
    };
    el.onchange = function (e) { if (e.target.id === "tCode") showNow(); };
    el.onclick = function (e) {
      var b = e.target.closest(".sim-bar button");
      if (b) { mode = b.getAttribute("data-m"); buyCode = null; S.set("simMode", mode); draw(); window.scrollTo(0, 0); return; }
      var c = e.target.closest("#tChips button");
      if (c) { el.querySelector("#tAmt").value = c.getAttribute("data-v"); return; }
      if (e.target.closest("#tBuy")) {
        var it = S.byCode[el.querySelector("#tCode").value], man = parseFloat(el.querySelector("#tAmt").value);
        if (!it || it.last == null) { S.toast("종목을 골라 주세요"); return; }
        if (!(man > 0)) { S.toast("금액을 넣어 주세요"); return; }
        var ts = S.trades();
        ts.push({ id: Date.now().toString(36), code: it.code, name: it.name, cur: it.cur, price: it.last, fx: it.cur === "USD" ? it.fx || null : 1, date: todayK(), amt: Math.round(man * 1e4) });
        S.set("myTrades", ts); buyCode = null; draw(); S.toast(it.name + " " + S.won(man * 1e4) + "어치 사 봤어요"); return;
      }
      var sb = e.target.closest("[data-sell]");
      if (sb) {
        var ts2 = S.trades(), t = ts2.filter(function (x) { return x.id === sb.getAttribute("data-sell"); })[0], it2 = t && S.byCode[t.code];
        if (!t || !it2 || it2.last == null) { S.toast("지금 가격을 못 받아서 팔 수 없어요"); return; }
        if (!confirm(t.name + "을(를) 지금 가격 " + S.price(it2) + "으로 팔아 볼까요?")) return;
        t.sold = { price: it2.last, fx: t.cur === "USD" ? it2.fx || t.fx : 1, date: todayK() };
        S.set("myTrades", ts2); draw(); S.toast("팔아 봤어요"); return;
      }
      var db = e.target.closest("[data-del]");
      if (db) {
        if (!confirm("이 모의 투자 기록을 지울까요?")) return;
        S.set("myTrades", S.trades().filter(function (x) { return x.id !== db.getAttribute("data-del"); })); draw(); S.toast("지웠어요");
      }
    };
    S.simLoading = true;
    draw();
    S.loadSim().then(function () { S.simLoading = false; draw(); }).catch(function () { S.simLoading = false; S.sim = null; draw(); });
  };

  /* ---------- 소리로 읽기 ---------- */
  var synth = window.speechSynthesis;
  S.canSpeak = !!synth;
  S.sayText = function (it) {
    if (it.error) return it.name + ". 오늘은 가격을 받아 오지 못했어요.";
    var t = it.name + ". " + it.when + " 가격은 " + S.price(it).replace("$", "") + (it.cur === "USD" ? " 달러" : "") + ". ";
    var won = S.inWon(it); if (won) t += "우리 돈으로 약 " + won + ". ";
    var p = Math.abs(it.pct).toFixed(1);
    t += S.cls(it.pct) === "up" ? "전날보다 " + p + "퍼센트 올랐어요." : S.cls(it.pct) === "down" ? "전날보다 " + p + "퍼센트 내렸어요." : "전날과 거의 같아요.";
    var m = S.mine(it);
    if (m) t += " 산 가격보다 " + Math.abs(m.r).toFixed(1) + "퍼센트 " + (m.r >= 0 ? "올라 있어요." : "내려 있어요.");
    return t;
  };
  var speakingBtn = null;
  S.speak = function (texts, btn) {
    if (!synth) return;
    if (speakingBtn) { synth.cancel(); var was = speakingBtn; speakingBtn.classList.remove("on"); speakingBtn = null; if (was === btn) return; }
    synth.cancel();
    if (!Array.isArray(texts)) texts = [texts];
    if (btn) { btn.classList.add("on"); speakingBtn = btn; }
    texts.forEach(function (t, i) {
      var u = new SpeechSynthesisUtterance(t); u.lang = "ko-KR"; u.rate = 0.92;
      if (i === texts.length - 1) u.onend = u.onerror = function () { if (speakingBtn) speakingBtn.classList.remove("on"); speakingBtn = null; };
      synth.speak(u);
    });
  };
  S.stopSpeak = function () { if (synth) synth.cancel(); if (speakingBtn) speakingBtn.classList.remove("on"); speakingBtn = null; };

  /* ---------- 알림 한 줄 ---------- */
  var toastT = null;
  /* ---------- 지금 바로 새로 받기 ----------
     GitHub 에 '가격 새로 받기' 실행을 부탁해요. 부탁하려면 '실행 열쇠'(GitHub 토큰)가 필요한데,
     공개 페이지라 열쇠를 페이지에 넣지 않고, 이 기기에 한 번 넣어 두면 이 기기에만 저장돼요.
     열쇠는 api.github.com 에만 보내요. */
  var GH = "https://api.github.com/repos/Why-Rookie/daily-stock/actions";
  function ghKey() { try { return localStorage.getItem("ghKey") || ""; } catch (e) { return ""; } }
  function gh(path, opt) {
    opt = opt || {};
    return fetch(GH + path, { method: opt.method || "GET", cache: "no-store",
      headers: { "Authorization": "Bearer " + ghKey(), "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
      body: opt.body ? JSON.stringify(opt.body) : undefined });
  }
  function kstHour() { return new Date(Date.now() + 9 * 3600e3).getUTCHours(); }
  S.syncEstimate = function () { return kstHour() < 15 ? { min: 15, why: "아침~낮에는 미국 전체 종목 가격까지 받아서" } : { min: 5, why: "" }; };
  function mmss(sec) { sec = Math.max(0, Math.round(sec)); return (sec >= 60 ? Math.floor(sec / 60) + "분 " : "") + (sec % 60) + "초"; }
  var ov = null, timer = null;
  function overlay(html) {
    if (!ov) {
      ov = document.createElement("div"); ov.className = "sy-ov";
      ov.addEventListener("click", function (e) {
        if (e.target === ov || e.target.closest("[data-sy=close]")) { closeOv(); return; }
        var a = e.target.closest("[data-sy]"); if (!a) return;
        var k = a.getAttribute("data-sy");
        if (k === "save") { var v = (document.getElementById("syKey").value || "").trim(); if (!/^(github_pat_|ghp_)[A-Za-z0-9_]{20,}$/.test(v)) { S.toast("열쇠 모양이 맞지 않아요. 다시 붙여 넣어 주세요"); return; } try { localStorage.setItem("ghKey", v); } catch (x) {} S.syncNow(); }
        else if (k === "forget") { try { localStorage.removeItem("ghKey"); } catch (x) {} S.toast("이 기기의 열쇠를 지웠어요"); setupView(); }
        else if (k === "reload") { location.reload(); }
        else if (k === "setup") { setupView(); }
        else if (k === "go") { S.syncNow(); }
      });
      document.body.appendChild(ov);
    }
    ov.innerHTML = '<div class="sy-box" role="dialog" aria-modal="true"><button class="sy-x" data-sy="close" aria-label="닫기">✕</button>' + html + "</div>";
    ov.hidden = false;
  }
  function closeOv() { if (ov) ov.hidden = true; if (timer) { clearTimeout(timer); timer = null; } }
  function setupView(msg) {
    var has = !!ghKey();
    overlay('<h3>🔄 지금 새로 받기</h3>' + (msg ? '<p class="sy-warn">' + S.esc(msg) + "</p>" : "") +
      '<p>이 기기에서 누르자마자 받으려면, 처음 한 번 <b>실행 열쇠</b>를 넣어 주세요. 열쇠는 이 기기에만 저장돼요.</p>' +
      '<input id="syKey" type="password" autocomplete="off" placeholder="github_pat_로 시작하는 열쇠 붙여 넣기">' +
      '<button class="btn pri block" data-sy="save">저장하고 지금 받기</button>' +
      (has ? '<button class="btn block" data-sy="forget" style="margin-top:.5em">이 기기의 열쇠 지우기</button>' : "") +
      '<hr><p class="mute">열쇠가 없어도 ‘다시 불러오기’로 가장 최근에 받아 둔 가격을 바로 볼 수 있어요.</p><button class="btn block" data-sy="reload">다시 불러오기</button>');
  }
  function progress(run, startMs) {
    var est = S.syncEstimate(), el = (Date.now() - startMs) / 1000, pct = Math.min(95, el / (est.min * 60) * 100);
    var st = run && run.status === "queued" ? "차례를 기다리는 중" : "가격을 받는 중";
    overlay('<h3>🔄 ' + st + "이에요</h3>" +
      '<div class="sy-bar"><i style="width:' + pct.toFixed(0) + '%"></i></div>' +
      '<p><b>' + mmss(el) + " 지났어요</b> · 보통 " + est.min + "분쯤 걸려요" + (est.why ? "(" + est.why + ")" : "") + ".</p>" +
      '<p class="mute">이 창을 닫아도 계속 받아요. 다 받으면 화면이 저절로 새로 고쳐져요.</p><button class="btn block" data-sy="close">닫기</button>');
  }
  function watch(runId, startMs, before) {
    var tick = function () {
      gh("/runs/" + runId).then(function (r) { return r.ok ? r.json() : Promise.reject(r.status); }).then(function (run) {
        if (ov && !ov.hidden) progress(run, startMs);
        if (run.status !== "completed") { timer = setTimeout(tick, 15000); return; }
        S.set("syncRun", null);
        if (run.conclusion !== "success") { overlay('<h3>받지 못했어요</h3><p>이번에는 가격을 받는 중에 문제가 생겼어요. 조금 뒤 다시 눌러 주세요.</p><button class="btn block" data-sy="close">닫기</button>'); return; }
        // 페이지가 새 자료로 바뀌기까지 1~2분 더 걸려요
        var tries = 0, check = function () {
          fetch("data.json?t=" + Date.now(), { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (d) {
            if (d.updated_kst && d.updated_kst !== before) { S.toast("새 가격을 받았어요"); setTimeout(function () { location.reload(); }, 800); }
            else if (++tries < 16) { if (ov && !ov.hidden) overlay('<h3>거의 다 됐어요</h3><p>받은 가격을 페이지에 올리는 중이에요. 1~2분이면 돼요.</p>'); timer = setTimeout(check, 15000); }
            else { overlay('<h3>받았어요</h3><p>페이지가 늦게 바뀌고 있어요. 조금 뒤 다시 열어 주세요.</p><button class="btn block" data-sy="reload">다시 불러오기</button>'); }
          }).catch(function () { timer = setTimeout(check, 15000); });
        };
        check();
      }).catch(function (code) {
        if (code === 401 || code === 403) { S.set("syncRun", null); setupView("열쇠가 맞지 않거나 기한이 지났어요. 새 열쇠를 넣어 주세요."); return; }
        timer = setTimeout(tick, 20000);
      });
    };
    tick();
  }
  S.syncNow = function () {
    if (!ghKey()) { setupView(); return; }
    var saved = S.get("syncRun", null), before = (S.data && S.data.updated_kst) || "";
    if (saved && Date.now() - saved.t < 40 * 60e3) { progress({ status: "in_progress" }, saved.t); watch(saved.id, saved.t, saved.before || before); return; }
    overlay("<h3>🔄 부탁하는 중이에요…</h3>");
    var t0 = Date.now();
    // 이미 돌고 있는 실행이 있으면 그걸 기다려요
    gh("/workflows/daily.yml/runs?per_page=5").then(function (r) { if (!r.ok) throw r.status; return r.json(); }).then(function (j) {
      var live = (j.workflow_runs || []).filter(function (x) { return x.status !== "completed"; })[0];
      if (live) { var t = Date.parse(live.run_started_at || live.created_at) || t0; S.set("syncRun", { id: live.id, t: t, before: before }); progress(live, t); watch(live.id, t, before); return; }
      return gh("/workflows/daily.yml/dispatches", { method: "POST", body: { ref: "main" } }).then(function (r) {
        if (!r.ok) throw r.status;
        var find = function (n) {
          gh("/workflows/daily.yml/runs?event=workflow_dispatch&per_page=1").then(function (r2) { return r2.json(); }).then(function (j2) {
            var run = (j2.workflow_runs || [])[0];
            if (run && Date.parse(run.created_at) >= t0 - 60e3) { S.set("syncRun", { id: run.id, t: t0, before: before }); progress(run, t0); watch(run.id, t0, before); }
            else if (n < 10) setTimeout(function () { find(n + 1); }, 3000);
            else overlay('<h3>부탁은 보냈어요</h3><p>실행이 곧 시작될 거예요. 몇 분 뒤 다시 열어 주세요.</p><button class="btn block" data-sy="close">닫기</button>');
          });
        };
        find(0);
      });
    }).catch(function (code) {
      if (code === 401 || code === 403 || code === 404) setupView("열쇠가 맞지 않거나 기한이 지났어요. 새 열쇠를 넣어 주세요.");
      else overlay('<h3>연결하지 못했어요</h3><p>인터넷 연결을 확인하고 다시 눌러 주세요.</p><button class="btn block" data-sy="close">닫기</button>');
    });
  };
  document.addEventListener("click", function (e) { var b = e.target.closest && e.target.closest("[data-act=syncnow]"); if (b) { e.preventDefault(); e.stopPropagation(); S.syncNow(); } }, true);
  // 받는 중에 페이지를 다시 열면 이어서 보여 줘요
  setTimeout(function () { var r = S.get("syncRun", null); if (r && ghKey() && Date.now() - r.t < 40 * 60e3) S.syncNow(); else if (r) S.set("syncRun", null); }, 1500);

  S.toast = function (msg) {
    var el = document.getElementById("toast");
    if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
    el.textContent = msg; el.classList.add("show");
    clearTimeout(toastT); toastT = setTimeout(function () { el.classList.remove("show"); }, 2200);
  };

  /* ---------- 앱 설치, 오프라인, 오래 켜 두면 새로 고침 ---------- */
  S.setupApp = function (btn) {
    var ask = null;
    if (btn) {
      window.addEventListener("beforeinstallprompt", function (e) { e.preventDefault(); ask = e; btn.hidden = false; });
      btn.addEventListener("click", function () {
        if (!ask) return;
        ask.prompt(); ask.userChoice.then(function () { ask = null; btn.hidden = true; });
      });
      window.addEventListener("appinstalled", function () { btn.hidden = true; });
    }
    if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(function () {});
    var loaded = Date.now();
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible" && Date.now() - loaded > 30 * 60 * 1000) location.reload();
    });
  };
})();
