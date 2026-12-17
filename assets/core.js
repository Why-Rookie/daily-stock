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
        S.data = d; S.items = d.items || []; S.byCode = {};
        S.items.forEach(function (it) { S.byCode[it.code] = it; });
        S.syncDefaults();
        return d;
      });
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
  S.addCode = function (c) { var l = S.myList(); if (l.indexOf(c) < 0) { l.push(c); S.saveList(l); } };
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
  S.setBuy = function (c, p, q) { var b = S.buys(); if (p > 0) b[c] = { p: p, q: q > 0 ? q : 0 }; else delete b[c]; S.set("buy", b); };
  S.mine = function (it) {
    var b = S.buys()[it.code];
    if (!b || !b.p || it.last == null) return null;
    var r = (it.last / b.p - 1) * 100;
    var out = { p: b.p, q: b.q, r: r };
    if (b.q) {
      var k = it.cur === "USD" && it.fx ? it.fx : (it.cur === "KRW" ? 1 : null);
      out.gain = (it.last - b.p) * b.q; out.value = it.last * b.q;
      if (k) { out.gainW = out.gain * k; out.valueW = out.value * k; }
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
    return (it.name + it.code + (it.symbol || "")).replace(/\s+/g, "").toLowerCase().indexOf(q) >= 0;
  };
  S.filterKind = function (it, f) {
    if (f === "us") return it.market === "미국" && it.kind !== "ETF";
    if (f === "kr") return it.market === "한국" && it.kind !== "ETF";
    if (f === "etf") return it.kind === "ETF";
    return true;
  };

  /* ---------- 그래프 ---------- */
  S.PERIODS = [["1달", 21], ["3달", 63], ["6달", 126], ["1년", 260]];
  S.slice = function (it, days) {
    var n = Math.min(days + 1, (it.closes || []).length);
    return { dates: it.dates.slice(-n), closes: it.closes.slice(-n) };
  };
  // 넓이 그래프. 기간의 처음 가격보다 높으면 빨강, 낮으면 파랑
  S.chart = function (box, it, days, opts) {
    opts = opts || {};
    var FS = opts.fs || 12, bw = box.clientWidth || 0;
    var W = bw > 200 ? Math.round(bw) : (opts.w || 640), H = Math.round(Math.max(200, Math.min(320, W * 0.55)));
    var PL = 4, PR = opts.axis === false ? 6 : Math.round(FS * 5.2), PT = 14, PB = Math.round(FS * 2);
    var s = S.slice(it, days), c = s.closes, n = c.length;
    if (n < 2) { box.innerHTML = '<p class="empty-note">그래프를 그릴 자료가 부족해요.</p>'; return; }
    var lo = Math.min.apply(null, c), hi = Math.max.apply(null, c);
    if (hi === lo) { hi += 1; lo -= 1; }
    var pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    if (opts.axis !== false) {
      var lw = Math.max(S.price(it, hi).length, S.price(it, lo).length);
      PR = Math.round(FS * 0.6 * lw) + 10;
    }
    var X = function (i) { return PL + (W - PL - PR) * i / (n - 1); };
    var Y = function (v) { return PT + (H - PT - PB) * (hi - v) / (hi - lo); };
    var up = c[n - 1] >= c[0], col = up ? "#e42939" : "#1e6fe8";
    var gid = "g" + Math.random().toString(36).slice(2, 8);
    var pts = c.map(function (v, i) { return X(i).toFixed(1) + "," + Y(v).toFixed(1); }).join(" ");
    var g = '<defs><linearGradient id="' + gid + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + col + '" stop-opacity=".22"/><stop offset="1" stop-color="' + col + '" stop-opacity="0"/></linearGradient></defs>';
    // 가로 눈금
    for (var k = 0; k <= 3; k++) {
      var v = lo + (hi - lo) * (k + 0.5) / 4, y = Y(v);
      g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '" stroke="#eef2ef"/>';
      if (opts.axis !== false) g += '<text x="' + (W - PR + 6) + '" y="' + (y + 4).toFixed(1) + '" font-size="' + FS + '" fill="#98a39b">' + S.esc(S.price(it, v)) + "</text>";
    }
    // 시작가 점선
    g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + Y(c[0]).toFixed(1) + '" y2="' + Y(c[0]).toFixed(1) + '" stroke="#b9c3bc" stroke-dasharray="3 4"/>';
    g += '<polygon fill="url(#' + gid + ')" points="' + X(0).toFixed(1) + "," + (H - PB) + " " + pts + " " + X(n - 1).toFixed(1) + "," + (H - PB) + '"/>';
    g += '<polyline fill="none" stroke="' + col + '" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" points="' + pts + '"/>';
    // 날짜(처음, 가운데, 끝)
    [0, Math.floor((n - 1) / 2), n - 1].forEach(function (i, j) {
      var anchor = j === 0 ? "start" : j === 2 ? "end" : "middle";
      g += '<text x="' + X(i).toFixed(1) + '" y="' + (H - 5) + '" font-size="' + FS + '" fill="#98a39b" text-anchor="' + anchor + '">' + S.esc(S.dateTxt(s.dates[i])) + "</text>";
    });
    // 끝 점
    g += '<circle cx="' + X(n - 1).toFixed(1) + '" cy="' + Y(c[n - 1]).toFixed(1) + '" r="4" fill="' + col + '" stroke="#fff" stroke-width="2"/>';
    g += '<g class="cross" style="display:none"><line y1="' + PT + '" y2="' + (H - PB) + '" stroke="#17201a" stroke-opacity=".35"/><circle r="5" fill="#fff" stroke="' + col + '" stroke-width="2.5"/></g>';
    box.innerHTML = '<svg viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + S.esc(it.name) + ' 가격 그래프">' + g + "</svg>";
    var svg = box.querySelector("svg"), cross = svg.querySelector(".cross");
    var out = opts.readout;
    var base = function () {
      if (!out) return;
      var ch = (c[n - 1] / c[0] - 1) * 100;
      out.innerHTML = S.esc(S.dateTxt(s.dates[0])) + "부터 지금까지 " + '<b class="' + S.cls(ch) + '">' + S.pct(ch) + "</b>" +
        ' <span class="mute">· 가장 높을 때 ' + S.esc(S.price(it, Math.max.apply(null, c))) + " · 가장 낮을 때 " + S.esc(S.price(it, Math.min.apply(null, c))) + "</span>";
    };
    base();
    var show = function (ev) {
      var r = svg.getBoundingClientRect(); if (!r.width) return;
      var p = ev.touches ? ev.touches[0] : ev;
      var x = (p.clientX - r.left) * W / r.width;
      var i = Math.round((x - PL) / (W - PL - PR) * (n - 1)); i = Math.max(0, Math.min(n - 1, i));
      cross.style.display = "";
      cross.querySelector("line").setAttribute("x1", X(i)); cross.querySelector("line").setAttribute("x2", X(i));
      cross.querySelector("circle").setAttribute("cx", X(i)); cross.querySelector("circle").setAttribute("cy", Y(c[i]));
      if (out) {
        var ch = (c[i] / c[0] - 1) * 100;
        out.innerHTML = "<b>" + S.esc(S.dateTxt(s.dates[i], true)) + "</b> " + S.esc(S.price(it, c[i])) +
          ' <span class="' + S.cls(ch) + '">(' + S.pct(ch) + ")</span>";
      }
    };
    var hide = function () { cross.style.display = "none"; base(); };
    svg.addEventListener("pointermove", show); svg.addEventListener("pointerdown", show);
    svg.addEventListener("pointerleave", hide); svg.addEventListener("touchend", hide);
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
  S.statsHTML = function (it) {
    var rows = [
      ["1주일", it.w, 1], ["1달", it.m, 1], ["3달", it.m3, 1], ["1년", it.y, 1],
      ["1년 최고", it.hi], ["1년 최저", it.lo], ["한 달 평균", it.ma20], ["석 달 평균", it.ma60]
    ];
    return '<div class="stats">' + rows.map(function (r) {
      var v = r[2] ? '<span class="' + S.cls(r[1]) + '">' + S.pct(r[1]) + "</span>" : S.esc(S.price(it, r[1]));
      return '<div class="stat"><span class="k">' + r[0] + (r[2] ? " 수익률" : "") + '</span><span class="v num">' + v + "</span></div>";
    }).join("") + "</div>";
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
      return '<li><a href="' + S.esc(n.u) + '" target="_blank" rel="noopener noreferrer"><div class="t">' + S.esc(n.t) + '</div><div class="m">' + meta + "</div></a></li>";
    }).join("") + "</ul>";
  };
  S.mineHTML = function (it) {
    var m = S.mine(it); if (!m) return "";
    var s = '<div class="stat"><span class="k">산 가격 대비</span><span class="v num ' + S.cls(m.r) + '">' + S.pct(m.r) + "</span></div>";
    if (m.q) {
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
    return '<div class="band" aria-hidden="true">' +
      '<i class="b80" style="left:' + x(f.lo80) + ";width:" + w(f.lo80, f.hi80) + '"></i>' +
      '<i class="b50" style="left:' + x(f.lo50) + ";width:" + w(f.lo50, f.hi50) + '"></i>' +
      '<i class="now" style="left:' + x(it.last) + '"></i><i class="md" style="left:' + x(f.mid) + '"></i></div>' +
      '<div class="band-k"><span><i class="k50"></i>두 번 중 한 번</span><span><i class="k80"></i>열 번 중 여덟 번</span><span><i class="know"></i>지금</span><span><i class="kmd"></i>보통이면</span></div>';
  };
  function fcBlock(it, f, label) {
    var p = Math.round(f.p_up * 100);
    var pc = function (v) { var r = rel(it, v); return '<span class="' + S.cls(r) + '">' + S.pct(r, 1) + "</span>"; };
    return '<div class="fc-box">' +
      '<div class="fc-h"><b>' + label + '</b><span class="mute">비슷한 흐름 ' + comma(f.n, 0) + "번 기준</span></div>" +
      '<div class="fc-big"><span class="' + (p >= 50 ? "up" : "down") + '">' + p + "%</span> 확률로 올랐어요</div>" +
      '<div class="gauge" aria-hidden="true"><i style="width:' + p + '%"></i></div>' +
      '<div class="gauge-l"><span class="up">오름 ' + p + '%</span><span class="down">내림 ' + (100 - p) + "%</span></div>" +
      '<div class="fc-mid">보통이면 <b class="num">' + S.esc(S.price(it, f.mid)) + "</b> " + pc(f.mid) + "</div>" +
      S.bandHTML(it, f) +
      '<div class="stats fc-st">' +
      '<div class="stat"><span class="k">두 번 중 한 번</span><span class="v num">' + S.esc(S.price(it, f.lo50)) + " ~ " + S.esc(S.price(it, f.hi50)) + "</span></div>" +
      '<div class="stat"><span class="k">열 번 중 여덟 번</span><span class="v num">' + S.esc(S.price(it, f.lo80)) + " ~ " + S.esc(S.price(it, f.hi80)) + "</span></div>" +
      "</div>" +
      (f.cov50 != null ? '<p class="fc-cov">지난 2년 동안 실제 가격이 <b>두 번 중 한 번 범위</b>에 들어온 때 <b>' + P(f.cov50) + "</b>, <b>여덟 번 범위</b>에 들어온 때 <b>" + P(f.cov80) + "</b>였어요.</p>" : "") +
      "</div>";
  }
  S.fcHTML = function (it) {
    var f = it.fc;
    if (!f || (!f.d7 && !f.d30)) return '<p class="empty-note">자료가 아직 부족해서 예상을 내지 못했어요.</p>';
    var h = '<p class="sub fc-why">' + S.esc(f.state_words) + " 그 뒤 어떻게 됐는지 지난 5년을 세어 봤어요. 범위는 요즘 이 종목이 흔들리는 크기에 맞췄어요.</p>";
    h += '<div class="fc-two">' + (f.d7 ? fcBlock(it, f.d7, "7일 뒤 (다음 주)") : "") + (f.d30 ? fcBlock(it, f.d30, "한 달 뒤") : "") + "</div>";
    var d = f.d30 || f.d7;
    if (d.hit_rate != null) h += '<p class="sub" style="margin:.7em 0 0">오르내림 맞힌 비율(지난 2년): 7일 ' + P(f.d7 && f.d7.hit_rate) + ", 한 달 " + P(f.d30 && f.d30.hit_rate) +
      '. <span class="mute">늘 ‘오른다’고만 했다면 ' + P(f.d7 && f.d7.always_up_rate) + ", " + P(f.d30 && f.d30.always_up_rate) + "였어요.</span></p>";
    h += '<p class="note">범위를 더 좁히면 맞는 비율이 그만큼 떨어져서, 맞은 비율과 함께 보여 드려요. 참고용이고 앞날을 약속하지 않아요.</p>';
    return h;
  };

  /* ---------- 크게 오를 가능성 ---------- */
  S.growthEvidence = function (it) {
    var g = it.g || {}, r = g.ranks || {}, ev = [];
    var top = function (x) { return x == null ? "" : x >= 0.5 ? " · 전체 중 상위 " + Math.max(1, Math.round((1 - x) * 100)) + "%" : " · 전체 중 하위 " + Math.max(1, Math.round(x * 100)) + "%"; };
    var mark = function (x) { return x == null ? "mid" : x >= 0.6 ? "good" : x <= 0.4 ? "bad" : "mid"; };
    if (g.mom != null) ev.push({ k: "1년 흐름", v: S.pct(g.mom * 100, 1), c: S.cls(g.mom), m: mark(r.mom),
      w: "최근 한 달을 뺀 지난 1년 수익률" + top(r.mom) + ". 꾸준히 오른 종목이 그 뒤로도 더 오른 경우가 많다는 연구가 있어요." });
    if (g.ma200 != null) ev.push({ k: "장기 추세", v: (g.ma200 >= 0 ? "200일 평균보다 " + S.pct(g.ma200 * 100, 1) + " 위" : "200일 평균보다 " + S.pct(Math.abs(g.ma200) * 100, 1).replace(/^[+−]/, "") + " 아래"),
      c: S.cls(g.ma200), m: g.ma200 >= 0 ? "good" : "bad", w: g.ma200 >= 0 ? "길게 보면 오르는 흐름 위에 있어요." : "길게 보면 내리는 흐름이에요." });
    if (g.rev_g != null || g.earn_g != null) {
      var parts = [];
      if (g.rev_g != null) parts.push("매출 " + S.pct(g.rev_g * 100, 0));
      if (g.earn_g != null) parts.push("이익 " + S.pct(g.earn_g * 100, 0));
      ev.push({ k: "실적 성장", v: parts.join(", "), c: S.cls((g.rev_g || 0) + (g.earn_g || 0)), m: mark(r.fin),
        w: "최근 분기를 1년 전 같은 분기와 비교했어요" + top(r.fin) + ". 자료: 야후 파이낸스" });
    }
    if (g.upside != null) ev.push({ k: "전문가 목표가", v: S.price(it, g.target) + " (" + S.pct(g.upside * 100, 0) + ")", c: S.cls(g.upside), m: g.upside_out ? "mid" : mark(r.upside),
      w: "증권사 분석가 " + g.n_an + "명의 평균 목표가" + (g.rec ? ", 의견은 ‘" + g.rec + "’" : "") + (g.upside_out ? ". 지금 가격과 너무 동떨어져 있어서 점수에는 넣지 않았어요" : top(r.upside)) + ". 목표가는 자주 빗나가요." });
    if (g.p_big != null) ev.push({ k: "한 달에 10% 넘게 오른 적", v: P(g.p_big), c: "", m: g.p_big > g.base_big + 0.02 ? "good" : g.p_big < g.base_big - 0.02 ? "bad" : "mid",
      w: "지금과 흐름이 비슷했을 때 기준이에요. 이 종목 평소에는 " + P(g.base_big) + "였어요." });
    if (g.mdd != null) {
      var big = g.vol > 0.5 ? "큰 편" : g.vol > 0.28 ? "보통" : "작은 편";
      ev.push({ k: "위험(흔들림)", v: big, c: "", m: g.vol > 0.5 ? "bad" : g.vol > 0.28 ? "mid" : "good",
        w: "지난 1년 가장 높을 때에서 가장 많이 떨어진 폭 " + S.pct(g.mdd * 100, 0) + ". 크게 오를 수 있는 종목은 크게 떨어질 수도 있어요." });
    }
    return ev;
  };
  S.evHTML = function (ev, max) {
    if (max) ev = ev.slice(0, max);
    var ic = { good: "▲", bad: "▼", mid: "•" };
    return '<ul class="ev">' + ev.map(function (e) {
      return '<li class="' + e.m + '"><span class="ev-i">' + ic[e.m] + '</span><div><div class="ev-k">' + S.esc(e.k) + ' <b class="' + e.c + '">' + S.esc(e.v) + '</b></div><div class="ev-w">' + S.esc(e.w) + "</div></div></li>";
    }).join("") + "</ul>";
  };
  S.gradeCls = function (g) { return g === "높은 편" ? "up" : g === "낮은 편" ? "down" : "flat"; };
  S.growthHTML = function (it) {
    var g = it.g;
    if (!g || g.score == null) return '<p class="empty-note">자료가 부족해서 아직 따져 보지 못했어요.</p>';
    return '<div class="gr-head"><div><div class="sub">크게 오를 가능성</div><div class="gr-grade ' + S.gradeCls(g.grade) + '">' + S.esc(g.grade) + "</div></div>" +
      '<div class="gr-score"><b class="num">' + g.score + '</b><span>점</span><div class="mute">' + g.of + "개 중 " + g.rank + "위</div></div></div>" +
      '<div class="gauge g-score" aria-hidden="true"><i style="width:' + g.score + '%"></i></div>' +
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
        var right = '<div class="pk-r"><b class="up">' + P(p.p_up) + '</b><small>오른 비율</small></div>';
        var r = rel(it, p.mid);
        var body = '<div class="pk-b">보통이면 <b>' + S.esc(S.price(it, p.mid)) + '</b> <span class="' + S.cls(r) + '">' + S.pct(r, 1) + "</span> · 두 번 중 한 번 범위 " + S.esc(S.price(it, p.lo50)) + " ~ " + S.esc(S.price(it, p.hi50)) + "</div>" +
          '<div class="pk-e">근거: 비슷한 흐름 ' + comma(p.n, 0) + "번 중 " + Math.round(p.p_up * p.n) + "번 올랐어요. 이 방법이 이 종목에서 지난 2년 오르내림을 맞힌 비율 " + P(p.hit) + " (늘 ‘오른다’고만 했다면 " + P(p.always) + ")</div>";
        return pickRow(it, i + 1, right, body);
      }).join("") + "</div>";
      h += btBox((d.bt || {})[key], days, "이 방법을 지난 2년에 그대로 써 봤다면 (" + days + "일마다 5종목)");
    } else if (key === "y1") {
      var l1 = (d.picks || {}).y1 || [];
      h += '<p class="sub pk-why">1년 흐름, 장기 추세, 실적 성장, 전문가 목표가를 합친 ‘크게 오를 가능성’ 점수가 높은 종목이에요. ETF와 3배 ETF는 뺐어요.</p>';
      h += '<div class="pk-list">' + l1.map(function (p, i) {
        var it = S.byCode[p.code]; if (!it) return "";
        var right = '<div class="pk-r"><b class="up">' + p.score + '점</b><small>' + S.esc(it.g.grade) + "</small></div>";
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
        var body = '<div class="pk-b">100만원 → 보통 <b>' + won(s.med_money) + "</b>, 가장 나빴을 때 <b>" + won(s.worst_money) + "</b></div>" +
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
  S.simHTML = function () {
    var sm = S.sim, d = S.data;
    if (!sm) return '<p class="empty-note">모의 투자 기록을 불러오지 못했어요.</p>';
    var h = '<div class="warn">실제 돈은 오가지 않아요. 날마다 7일·30일 추천 5종목을 그날 가격으로 적어 두고, 기간이 지나면 실제 가격과 비교해요. 추천마다 100만원을 5종목에 똑같이 나눠 넣었다고 쳐요.</div>';
    h += '<div class="sim-sum">' + [["d7", "7일 추천"], ["d30", "30일 추천"]].map(function (x) {
      var s = (sm.sum || {})[x[0]] || { done: 0, open: 0 };
      var open = sm.entries.filter(function (e) { return e.h === x[0] && !e.done; });
      var next = open.length ? open[open.length - 1].due : null;
      if (!s.done) return '<div class="card sim-k"><div class="l">' + x[1] + '</div><div class="v mute">채점 전</div><div class="s">기록 ' + s.open + "번 진행 중" + (next ? " · 첫 채점 " + S.esc(mdK(next)) : "") + "</div></div>";
      return '<div class="card sim-k"><div class="l">' + x[1] + " · 채점 " + s.done + '번</div><div class="v ' + S.cls(s.avg) + '">' + S.pct(s.avg * 100, 1) + '</div><div class="s">100만원 → 평균 ' + won(s.money) + " · 오른 때 " + P(s.up) +
        (s.win != null ? " · 전체 평균(" + S.pct(s.avg_univ * 100, 1) + ")보다 잘한 때 " + P(s.win) : "") + "</div></div>";
    }).join("") + "</div>";
    var bt = d && d.bt || {};
    var mm = function (b, n) { return b && b.money_pick != null ? n + " 추천대로는 " + won(b.money_pick) + "(전체 종목을 고루 샀다면 " + won(b.money_univ) + ")" : ""; };
    if (bt.d7 || bt.d30) h += '<p class="sub" style="margin:.9em .2em">기다리는 동안 참고: 지난 2년 기록으로 시험해 보니 100만원이 ' + [mm(bt.d7, "7일"), mm(bt.d30, "30일")].filter(Boolean).join(", ") + "이 됐어요." + ([bt.d7, bt.d30].every(function (b) { return !b || b.money_pick < b.money_univ; }) ? " 짧은 기간 추천은 지금까지 고루 사는 것보다 못했으니 가볍게 보세요." : "") + "</p>";
    var es = sm.entries.slice(0, 40);
    h += '<h3 class="sim-h">추천 기록</h3>';
    h += es.length ? es.map(function (e) {
      var dt = mdK(e.date);
      var st = e.done ? '<span class="tag done">채점 끝</span>' : '<span class="tag wait">' + S.esc(mdK(e.due)) + " 채점</span>";
      var r = e.done ? e.ret : e.ret_now;
      var head = '<div class="se-h"><div><b>' + dt + " · " + (e.h === "d7" ? "7일" : "30일") + " 추천</b> " + st + '</div><div class="num ' + S.cls(r) + '"><b>' + S.pct(r == null ? null : r * 100, 1) + '</b><small class="mute"> · 100만원 → ' + won(r == null ? null : 1e6 * (1 + r)) + "</small></div></div>";
      var rows = e.picks.map(function (p) {
        var it = { cur: p.cur, last: p.price }, rr = e.done ? p.ret : p.ret_now, to = e.done ? p.exit : p.now;
        return '<tr><td>' + S.esc(p.name) + '</td><td class="num">' + S.esc(S.price(it, p.price)) + '</td><td class="num">' + S.esc(to == null ? "-" : S.price(it, to)) + '</td><td class="num ' + S.cls(rr) + '">' + S.pct(rr == null ? null : rr * 100, 1) + "</td></tr>";
      }).join("");
      return '<div class="card se">' + head + '<table class="se-t"><thead><tr><th>종목</th><th>추천 때</th><th>' + (e.done ? "채점 때" : "지금") + "</th><th>수익률</th></tr></thead><tbody>" + rows + "</tbody></table>" +
        (e.done && e.ret_univ != null ? '<div class="se-f">같은 기간 전체 종목 평균 <span class="' + S.cls(e.ret_univ) + '">' + S.pct(e.ret_univ * 100, 1) + "</span> · " + (e.ret > e.ret_univ ? "평균보다 잘했어요" : "평균보다 못했어요") + "</div>" : "") + "</div>";
    }).join("") : '<p class="empty-note">아직 기록이 없어요. 다음 업데이트부터 쌓여요.</p>';
    return h;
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
