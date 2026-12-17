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
  S.fcHTML = function (it) {
    var f = it.fc;
    if (!f) return '<p class="empty-note">자료가 아직 부족해서 한 달 뒤 예상을 내지 못했어요.</p>';
    var p = Math.round(f.p_up * 100);
    var word = p >= 60 ? "오른 적이 많았어요" : p <= 40 ? "내린 적이 많았어요" : "오르고 내린 게 비슷했어요";
    var hit = f.hit_rate != null ? Math.round(f.hit_rate * 100) : null;
    return '<div class="fc-box">' +
      '<div class="sub">지난 5년 중 지금과 흐름이 비슷했던 ' + comma(f.n, 0) + "번, 한 달 뒤에는</div>" +
      '<div class="fc-big"><span class="up">' + p + "%</span> 확률로 올랐어요</div>" +
      '<div class="gauge" aria-hidden="true"><i style="width:' + p + '%"></i></div>' +
      '<div class="gauge-l"><span class="up">오름 ' + p + "%</span><span class=\"down\">내림 " + (100 - p) + "%</span></div>" +
      '<div class="stats" style="margin-top:.6em">' +
      '<div class="stat"><span class="k">보통이면</span><span class="v num">' + S.esc(S.price(it, f.mid)) + "</span></div>" +
      '<div class="stat"><span class="k">범위</span><span class="v num">' + S.esc(S.price(it, f.low)) + " ~ " + S.esc(S.price(it, f.high)) + "</span></div>" +
      "</div>" +
      '<p class="sub" style="margin:.7em 0 0">' + S.esc(f.state_words) + " " + word + "." +
      (hit != null ? " 이 방법으로 지난 2년을 따져 보면 " + hit + "% 맞혔어요." : "") + "</p>" +
      '<p class="mute" style="margin:.4em 0 0;font-size:.85em">지난 흐름을 세어 본 참고 숫자예요. 앞날을 약속하지는 않아요.</p>' +
      "</div>";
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
