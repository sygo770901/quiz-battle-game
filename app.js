"use strict";
/* 搶答知識題 多人版 v1
   即時連線：Supabase Realtime（Broadcast 傳遊戲事件、Presence 管玩家與大廳房間列表）
   房主的瀏覽器是裁判：決定誰先搶到、計時、計分，再把整份狀態廣播給大家。 */
var SB_URL = "https://fulzguhwckqbiitffbbo.supabase.co";
var SB_KEY = "sb_publishable_Fl_QfdMozc-6EYZFLEOJkA_1mO_bSdl";
var MAX = 8, BUZZ_MS = 10000, ANS_MS = 10000, REVEAL_MS = 3000, DICE_MS = 10000, ROLL_MS = 1600, BUZZ_WINDOW = 300;
var AVATARS = ["🐱","🐶","🐼","🦊","🐸","🐵","🐯","🐰","🐨","🐷","🐧","🦁"];
var COLORS = ["#e11d48","#2563eb","#059669","#d97706","#7c3aed","#0891b2","#db2777","#65a30d"];
var QUESTIONS = BANK.qs, SRCS = BANK.srcs;
var params = new URLSearchParams(location.search);
var DEBUG = params.get("debug") === "1";
var FORCE_DICE = params.get("dice"); /* 測試用：all = 每題指定題；first = 第一題指定題 */
var catCounts = CATS.map(function(_, i){ return QUESTIONS.filter(function(q){ return q[0] === i; }).length; });

var sb = window.supabase.createClient(SB_URL, SB_KEY, { realtime: { params: { eventsPerSecond: 30 } } });

function $(id){ return document.getElementById(id); }
function shuffle(a){ for (var i = a.length - 1; i > 0; i--){ var j = Math.floor(Math.random() * (i + 1)); var t = a[i]; a[i] = a[j]; a[j] = t; } return a; }
function esc(s){ return String(s).replace(/[&<>"']/g, function(c){ return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]; }); }
function rid(n){ var a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", s = ""; for (var i = 0; i < n; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }
function hash(s){ var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h); }

var myId = sessionStorage.getItem("qb-id");
if (!myId){ myId = Math.random().toString(36).slice(2, 10); sessionStorage.setItem("qb-id", myId); }
var myAvatar = AVATARS[hash(myId) % AVATARS.length];

/* ---------- 音效（沿用單人版） ---------- */
var audioCtx = null, muted = false;
function beep(freq, dur, type, delay){
  if (muted) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === "suspended") audioCtx.resume();
    var t = audioCtx.currentTime + (delay || 0);
    var o = audioCtx.createOscillator(), g = audioCtx.createGain();
    o.type = type || "sine"; o.frequency.value = freq;
    g.gain.setValueAtTime(.16, t); g.gain.exponentialRampToValueAtTime(.001, t + dur);
    o.connect(g); g.connect(audioCtx.destination); o.start(t); o.stop(t + dur);
  } catch (e) {}
}
var sfx = {
  buzz: function(){ beep(880, .18, "square"); beep(1320, .22, "square", .09); },
  good: function(){ beep(659, .14, "sine"); beep(880, .16, "sine", .1); beep(1318, .26, "sine", .2); },
  bad: function(){ beep(220, .3, "sawtooth"); beep(165, .38, "sawtooth", .12); },
  dice: function(){ for (var i = 0; i < 6; i++) beep(300 + Math.random() * 500, .06, "square", i * .09); },
  tick: function(){ beep(1200, .05, "square"); }
};
$("btn-mute").addEventListener("click", function(){ muted = !muted; $("btn-mute").textContent = "音效：" + (muted ? "關" : "開"); });

var toastTimer = null;
function toast(msg){
  var el = $("toast"); el.textContent = msg; el.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(function(){ el.classList.remove("show"); }, 2800);
}
function showScreen(name){
  ["lobby", "room", "game", "result"].forEach(function(s){ $("scr-" + s).classList.toggle("hidden", s !== name); });
  if (curScreen !== name) window.scrollTo(0, 0);
  curScreen = name;
}
var curScreen = "lobby";

/* =================== 大廳 =================== */
var lobbyCh = null, lobbyReady = false;
$("nick").value = localStorage.getItem("qb-name") || "";
function myName(){ return ($("nick").value || "").trim().slice(0, 10); }
function needName(){
  var n = myName();
  if (!n){ $("lobby-err").textContent = "先輸入暱稱，朋友才認得你。"; $("nick").focus(); return null; }
  localStorage.setItem("qb-name", n); $("lobby-err").textContent = ""; return n;
}
function joinLobby(){
  if (lobbyCh) return;
  lobbyReady = false;
  lobbyCh = sb.channel("qb-lobby", { config: { presence: { key: myId } } });
  lobbyCh.on("presence", { event: "sync" }, renderRoomList);
  lobbyCh.subscribe(function(st){
    if (st === "SUBSCRIBED"){ lobbyReady = true; $("lobby-status").textContent = "● 即時"; $("lobby-status").classList.add("on"); publishLobby(); renderRoomList(); }
    else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT"){ $("lobby-status").textContent = "連線不穩，重試中…"; $("lobby-status").classList.remove("on"); }
  });
}
function leaveLobby(){ if (lobbyCh){ sb.removeChannel(lobbyCh); lobbyCh = null; lobbyReady = false; } }
var lastLobbyMeta = "", lastLobbyTrack = 0, lobbyTrackTimer = null;
function publishLobby(){
  if (R && S && S.hostId === myId){
    if (!lobbyCh){ joinLobby(); return; }
    if (!lobbyReady) return;
    var meta = { room: R.code, host: myName(), n: Math.max(1, presentList().length), max: MAX, status: S.status };
    var key = JSON.stringify(meta);
    if (key === lastLobbyMeta) return;
    /* Supabase 免費方案：每個連線 30 秒內最多 5 次 Presence 更新，所以至少隔 7 秒才更新一次大廳資訊 */
    var wait = lastLobbyTrack + 7000 - Date.now();
    if (wait > 0){ clearTimeout(lobbyTrackTimer); lobbyTrackTimer = setTimeout(publishLobby, wait + 50); return; }
    lastLobbyMeta = key; lastLobbyTrack = Date.now(); lobbyCh.track(meta);
  } else if (lobbyCh && lobbyReady && lastLobbyMeta){
    clearTimeout(lobbyTrackTimer); lastLobbyMeta = ""; lobbyCh.untrack();
  }
}
function lobbyRooms(){
  if (!lobbyCh) return [];
  var st = lobbyCh.presenceState(), seen = {}, out = [];
  Object.keys(st).forEach(function(k){
    (st[k] || []).forEach(function(m){ if (m.room && !seen[m.room]){ seen[m.room] = 1; out.push(m); } });
  });
  return out.sort(function(a, b){ return (a.status === "lobby" ? 0 : 1) - (b.status === "lobby" ? 0 : 1) || a.room.localeCompare(b.room); });
}
function renderRoomList(){
  var rooms = lobbyRooms();
  if (!rooms.length){ $("room-list").innerHTML = '<div class="empty">目前沒有房間，按「開房間」開第一間吧！</div>'; return; }
  $("room-list").innerHTML = rooms.map(function(m){
    var full = m.n >= (m.max || MAX);
    var tag = m.status === "lobby" ? '<span class="tag wait">等待中</span>' : '<span class="tag play">遊戲中</span>';
    return '<button type="button" class="room-item" data-room="' + esc(m.room) + '"' + (full ? " disabled" : "") + '>' +
      '<span class="rc">' + esc(m.room) + '</span><span class="rh">房主：' + esc(m.host || "?") + '</span>' + tag +
      '<span class="rn">' + m.n + '/' + (m.max || MAX) + '</span></button>';
  }).join("");
  Array.prototype.forEach.call($("room-list").querySelectorAll(".room-item"), function(b){
    b.addEventListener("click", function(){ if (needName()) enterRoom(b.getAttribute("data-room"), false); });
  });
}
$("btn-create").addEventListener("click", function(){
  if (!needName()) return;
  var taken = {}; lobbyRooms().forEach(function(m){ taken[m.room] = 1; });
  var code; do { code = rid(4); } while (taken[code]);
  enterRoom(code, true);
});
$("btn-code-join").addEventListener("click", function(){
  if (!needName()) return;
  var c = ($("code-in").value || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{4,5}$/.test(c)){ $("lobby-err").textContent = "房號是 4 個英數字，再檢查一下。"; return; }
  enterRoom(c, false);
});
$("code-in").addEventListener("keydown", function(e){ if (e.key === "Enter") $("btn-code-join").click(); });

/* =================== 房間連線 =================== */
var R = null; /* 本地連線資訊 */
var S = null; /* 房主廣播的權威狀態 */
var L = { qn: -1, buzzKey: "", openedAt: 0, buzzed: false, rolledFor: -1, deadline: 0, dur: 0, lastTick: -1, lastPhaseKey: "" };

function baseUrl(){ return location.origin + location.pathname; }
function roomLink(code){ return baseUrl() + "?room=" + code; }
function freshState(){
  return { v: 0, hostId: myId, status: "lobby", cats: CATS.map(function(){ return true; }), count: 10,
    roster: [], total: 0, completed: 0, deck: [], q: null, review: [], endMsg: "" };
}
function isHost(){ return !!(S && S.hostId === myId); }
function presentList(){
  if (!R) return [];
  return Object.keys(R.present).map(function(k){ return R.present[k]; })
    .sort(function(a, b){ return (a.joinedAt - b.joinedAt) || (a.id < b.id ? -1 : 1); });
}
function colorOf(id){
  var list = presentList(), i = list.findIndex(function(p){ return p.id === id; });
  if (i < 0 && S) i = S.roster.findIndex(function(p){ return p.id === id; });
  return COLORS[(i < 0 ? hash(id) : i) % COLORS.length];
}
function avatarHtml(id, av){ var c = colorOf(id); return '<span class="av" style="border-color:' + c + ';background:' + c + '22">' + esc(av || "🙂") + '</span>'; }
function inRoster(id){ return !!(S && S.roster.some(function(p){ return p.id === id; })); }
function rosterP(id){ return S ? S.roster.find(function(p){ return p.id === id; }) : null; }
function nameOf(id){ var p = rosterP(id) || (R && R.present[id]); return p ? p.name : "某人"; }

function enterRoom(code, asHost){
  leaveRoom(true);
  var name = myName();
  R = { code: code, ch: null, present: {}, joinedAt: Date.now(), seenHost: false, asHost: asHost, gotState: false };
  S = asHost ? freshState() : null;
  if (!asHost) leaveLobby();
  var keep = []; if (DEBUG) keep.push("debug=1"); if (FORCE_DICE) keep.push("dice=" + FORCE_DICE);
  history.replaceState(null, "", "?room=" + code + (keep.length ? "&" + keep.join("&") : ""));
  var ch = sb.channel("qb-room-" + code, { config: { presence: { key: myId }, broadcast: { self: false } } });
  R.ch = ch;
  ch.on("presence", { event: "sync" }, onPresence);
  ch.on("broadcast", { event: "state" }, function(m){ onState(m.payload); });
  ch.on("broadcast", { event: "intent" }, function(m){ if (isHost()) onIntent(m.payload); });
  ch.on("broadcast", { event: "hello" }, function(){ if (isHost()) pushState(); });
  ch.subscribe(function(st){
    if (!R || R.ch !== ch) return;
    if (st === "SUBSCRIBED"){
      ch.track({ id: myId, name: name, av: myAvatar, joinedAt: R.joinedAt });
      if (isHost()){ pushState(); publishLobby(); }
      else {
        ch.send({ type: "broadcast", event: "hello", payload: { from: myId } });
        setTimeout(function(){
          if (R && R.ch === ch && !R.gotState){
            var c = R.code; leaveRoom(); toast("找不到房間 " + c + "，可能已經解散了。");
          }
        }, 6000);
      }
    } else if (st === "CHANNEL_ERROR" || st === "TIMED_OUT"){
      toast("連線不穩，重新連線中…");
    }
  });
  $("room-code").textContent = code; $("hud-code").textContent = code;
  $("btn-line").href = "https://social-plugins.line.me/lineit/share?url=" + encodeURIComponent(roomLink(code));
  render();
}
function leaveRoom(silent){
  stopHostTimer();
  if (R && R.ch){ try { R.ch.untrack(); } catch (e) {} sb.removeChannel(R.ch); }
  var wasHost = isHost();
  R = null; S = null; L.qn = -1;
  clearTimeout(lobbyTrackTimer);
  if (wasHost && lobbyCh && lobbyReady && lastLobbyMeta){ lastLobbyMeta = ""; lobbyCh.untrack(); }
  if (!silent){
    history.replaceState(null, "", location.pathname + (DEBUG ? "?debug=1" : ""));
    showScreen("lobby"); joinLobby(); renderRoomList();
  }
}
window.addEventListener("pagehide", function(){ if (R && R.ch){ try { R.ch.untrack(); } catch (e) {} } });

function onPresence(){
  if (!R) return;
  var st = R.ch.presenceState(), p = {};
  Object.keys(st).forEach(function(k){ var m = st[k] && st[k][0]; if (m && m.id) p[m.id] = m; });
  var prev = R.present; R.present = p;
  /* 房間滿了：照加入時間排，排在第 9 個以後的人退出 */
  if (p[myId]){
    var order = presentList().map(function(x){ return x.id; });
    if (order.indexOf(myId) >= MAX){ leaveRoom(); toast("房間已滿（最多 " + MAX + " 人）"); return; }
  }
  if (S && p[S.hostId]) R.seenHost = true;
  if (S && !isHost() && R.seenHost && !p[S.hostId]) migrateHost();
  if (isHost()) hostOnPresence(prev, p);
  Object.keys(p).forEach(function(id){ if (!prev[id] && id !== myId && R.ready) toast((p[id].name || "有人") + " 加入了房間"); });
  Object.keys(prev).forEach(function(id){ if (!p[id] && id !== myId) toast((prev[id].name || "有人") + " 離開了房間"); });
  R.ready = true;
  publishLobby(); render();
}
function migrateHost(){
  var old = S.hostId, oldName = nameOf(old);
  var cand = presentList();
  if (!cand.length) return;
  var next = cand[0].id;
  S.hostId = next; R.seenHost = false;
  toast("房主 " + oldName + " 離開了，由 " + (next === myId ? "你" : cand[0].name) + " 接手當房主");
  if (next === myId){
    S.roster = S.roster.filter(function(r){ return !!R.present[r.id]; });
    if (S.status === "playing" && !S.roster.length){ hostEnd("房主離開了，沒有玩家可以繼續，本局結束"); }
    else if (S.status === "playing"){
      if (S.q && S.q.phase !== "reveal"){ S.q.phase = "reveal"; S.q.voided = true; S.q.remain = 1500; }
      pushState();
      setHostTimer(1500, hostNext);
    } else pushState();
    publishLobby();
  }
}
function onState(ns){
  if (!R) return;
  if (S && ns.hostId !== S.hostId && R.present[S.hostId] && ns.hostId !== myId && S.hostId === myId) return; /* 自己還是房主，忽略舊房主殘留訊息 */
  R.gotState = true;
  S = ns;
  if (S.q && typeof S.q.remain === "number"){ L.deadline = Date.now() + S.q.remain; L.dur = S.q.dur || S.q.remain; }
  render();
}

/* =================== 房主邏輯（裁判） =================== */
var hostTimer = { id: null, deadline: 0 };
function setHostTimer(ms, fn){ stopHostTimer(); hostTimer.deadline = Date.now() + ms; hostTimer.id = setTimeout(function(){ hostTimer.id = null; fn(); }, ms); }
function stopHostTimer(){ if (hostTimer.id) clearTimeout(hostTimer.id); hostTimer.id = null; }
function hostRemain(){ return hostTimer.id ? Math.max(0, hostTimer.deadline - Date.now()) : 0; }
var buzzPending = [], buzzWin = null;

function pushState(){
  if (!isHost() || !R) return;
  S.v++;
  if (S.q){ S.q.remain = hostRemain(); }
  var snap = JSON.parse(JSON.stringify(S));
  R.ch.send({ type: "broadcast", event: "state", payload: snap });
  R.gotState = true;
  if (S.q){ L.deadline = Date.now() + S.q.remain; L.dur = S.q.dur || S.q.remain; }
  render();
  publishLobby();
}
function sendIntent(o){
  o.from = myId;
  if (isHost()) onIntent(o);
  else if (R) R.ch.send({ type: "broadcast", event: "intent", payload: o });
}
function hostOnPresence(prev, p){
  if (S.status !== "playing"){ pushState(); return; }
  var gone = S.roster.filter(function(r){ return !p[r.id]; }).map(function(r){ return r.id; });
  if (!gone.length){ pushState(); return; }
  S.roster = S.roster.filter(function(r){ return !!p[r.id]; });
  if (!S.roster.length){ hostEnd("所有玩家都離開了"); return; }
  var q = S.q;
  if (q && q.phase !== "reveal"){
    if ((q.phase === "dice" || q.phase === "roll" || (q.designated && q.phase === "answer")) && gone.indexOf(q.pick) >= 0){
      q.voided = true; hostReveal(); return;
    }
    if (q.phase === "answer" && gone.indexOf(q.answering) >= 0){
      q.locked.push(q.answering); q.answering = null; hostAfterMiss(); return;
    }
    if (q.phase === "buzz" && eligible().length === 0){ hostReveal(); return; }
  }
  pushState();
}
function buildDeck(){
  var seen = {}, pool = [];
  QUESTIONS.forEach(function(q, i){
    if (!S.cats[q[0]]) return;
    var key = q[8].toLowerCase(); if (seen[key]) return; seen[key] = 1; pool.push(i);
  });
  return shuffle(pool);
}
function poolSize(){ return catCounts.reduce(function(s, n, i){ return s + (S && S.cats[i] ? n : 0); }, 0); }
function hostStart(){
  var count = Math.floor(+$("qcount").value);
  if (!S.cats.some(Boolean)){ $("setup-err").textContent = "至少要選 1 個分類。"; return; }
  if (!count || count < 10){ $("setup-err").textContent = "一局至少 10 題。"; return; }
  if (count > poolSize()){ $("setup-err").textContent = "選的分類只有 " + poolSize() + " 題，題數不能超過這個數字。"; return; }
  $("setup-err").textContent = "";
  S.count = count; S.total = count; S.completed = 0; S.review = []; S.endMsg = "";
  S.roster = presentList().slice(0, MAX).map(function(p){ return { id: p.id, name: p.name, av: p.av, score: 0, right: 0, wrong: 0 }; });
  S.deck = buildDeck().slice(0, count + 5);
  S.status = "playing";
  hostNext();
}
function eligible(){ return S.roster.filter(function(r){ return S.q.locked.indexOf(r.id) < 0; }); }
function hostNext(){
  if (!isHost() || S.status !== "playing") return;
  if (S.completed >= S.total || !S.roster.length){ hostEnd(""); return; }
  if (!S.deck.length) S.deck = buildDeck();
  var idx = S.deck.shift();
  var designated = FORCE_DICE === "all" || (FORCE_DICE === "first" && S.completed === 0) || (!FORCE_DICE && Math.random() < 0.15);
  S.q = { n: S.completed + 1, idx: idx, perm: shuffle([0, 1, 2, 3]), designated: designated, pick: null, dice: 0,
    phase: "buzz", answering: null, locked: [], outcomes: [], bonus: 0, buzzLeft: BUZZ_MS, round: 0, voided: false, dur: BUZZ_MS };
  if (designated){
    S.q.pick = S.roster[Math.floor(Math.random() * S.roster.length)].id;
    S.q.phase = "dice"; S.q.dur = DICE_MS;
    setHostTimer(DICE_MS, function(){ hostRoll(); });
    pushState();
  } else hostOpenBuzz(BUZZ_MS);
}
function hostOpenBuzz(ms){
  var q = S.q;
  q.phase = "buzz"; q.answering = null; q.round++; q.dur = BUZZ_MS;
  buzzPending = []; buzzWin = null;
  setHostTimer(ms, function(){ hostReveal(); });
  pushState();
}
function onIntent(o){
  if (!S || S.status !== "playing" || !S.q) return;
  var q = S.q;
  if (o.qn !== q.n) return;
  if (o.type === "buzz"){
    if (q.phase !== "buzz" || o.round !== q.round || !inRoster(o.from) || q.locked.indexOf(o.from) >= 0) return;
    if (buzzPending.some(function(b){ return b.from === o.from; })) return;
    buzzPending.push({ from: o.from, react: Math.max(0, +o.react || 0), at: Date.now() });
    if (!buzzWin) buzzWin = setTimeout(hostPickBuzz, BUZZ_WINDOW);
  } else if (o.type === "answer"){
    if (q.phase !== "answer" || o.from !== q.answering) return;
    hostAnswer(o.from, +o.opt);
  } else if (o.type === "roll"){
    if (q.phase !== "dice" || o.from !== q.pick) return;
    hostRoll();
  }
}
function hostPickBuzz(){
  buzzWin = null;
  var q = S.q; if (!q || q.phase !== "buzz" || !buzzPending.length) return;
  /* 誰最快：比「看到題目到按下」的反應時間（各自手機量），抵銷網路延遲 */
  buzzPending.sort(function(a, b){ return a.react - b.react || a.at - b.at; });
  var w = buzzPending[0];
  q.buzzLeft = hostRemain();
  q.bonus = Math.round(Math.max(0, BUZZ_MS - w.react) / BUZZ_MS * 50);
  q.answering = w.from; q.phase = "answer"; q.dur = ANS_MS;
  q.buzzers = buzzPending.map(function(b){ return b.from; });
  buzzPending = [];
  setHostTimer(ANS_MS, function(){ hostAnswer(w.from, -1); });
  pushState();
}
function addScore(id, pts, right){
  var p = rosterP(id); if (!p) return;
  p.score += pts; if (right) p.right++; else p.wrong++;
}
function hostAnswer(id, opt){
  var q = S.q; if (!q || q.phase !== "answer" || q.answering !== id) return;
  stopHostTimer();
  var qq = QUESTIONS[q.idx];
  var correct = opt >= 0 && opt < 4 && q.perm[opt] === 0;
  var mul = q.designated ? (q.dice || 1) : 1;
  var pts;
  if (correct){
    pts = (BASE[qq[1]] + (q.designated ? 0 : q.bonus)) * mul;
    q.outcomes.push({ id: id, kind: "correct", opt: opt, pts: pts });
    addScore(id, pts, true);
    q.winner = id;
    hostReveal();
  } else {
    pts = -50 * mul;
    q.outcomes.push({ id: id, kind: opt < 0 ? "timeout" : "wrong", opt: opt, pts: pts });
    addScore(id, pts, false);
    q.locked.push(id); q.answering = null;
    if (q.designated) hostReveal(); else hostAfterMiss();
  }
}
function hostAfterMiss(){
  var q = S.q;
  if (eligible().length === 0 || q.buzzLeft <= 300) hostReveal();
  else hostOpenBuzz(q.buzzLeft);
}
function hostRoll(){
  var q = S.q; if (!q || q.phase !== "dice") return;
  q.dice = 1 + Math.floor(Math.random() * 6);
  q.phase = "roll"; q.dur = ROLL_MS;
  setHostTimer(ROLL_MS, function(){
    if (!S.q || S.q !== q || q.phase !== "roll") return;
    q.phase = "answer"; q.answering = q.pick; q.dur = ANS_MS;
    setHostTimer(ANS_MS, function(){ hostAnswer(q.pick, -1); });
    pushState();
  });
  pushState();
}
function hostReveal(){
  var q = S.q; if (!q) return;
  q.phase = "reveal"; q.answering = null; q.dur = REVEAL_MS;
  S.completed++;
  S.review.push({ idx: q.idx, designated: q.designated, dice: q.dice, pick: q.pick, outcomes: q.outcomes, voided: q.voided,
    names: q.outcomes.reduce(function(m, o){ m[o.id] = nameOf(o.id); return m; }, {}) });
  setHostTimer(REVEAL_MS, hostNext);
  pushState();
}
function hostEnd(msg){
  stopHostTimer();
  S.status = "ended"; S.endMsg = msg || ""; if (S.q) S.q.remain = 0;
  pushState();
}
function hostAgain(){
  stopHostTimer();
  S.status = "lobby"; S.q = null; S.review = []; S.completed = 0; S.roster = []; S.endMsg = "";
  pushState();
}

/* =================== 房主設定畫面 =================== */
function renderCats(){
  $("cat-grid").innerHTML = CATS.map(function(c, i){
    return '<button type="button" class="cat" data-cat="' + i + '" aria-pressed="' + !!S.cats[i] + '">' +
      '<span class="tile" style="background:' + c.color + '">' + c.tile + '</span>' +
      '<span class="name">' + c.name + '</span><span class="count">' + catCounts[i] + ' 題</span></button>';
  }).join("");
  Array.prototype.forEach.call($("cat-grid").children, function(btn){
    btn.addEventListener("click", function(){
      if (!isHost()) return;
      var i = +btn.getAttribute("data-cat"); S.cats[i] = !S.cats[i]; pushState();
    });
  });
  var n = S.cats.filter(Boolean).length;
  $("pool-info").textContent = n ? ("已選 " + n + " 個分類，共 " + poolSize() + " 題可抽") : "還沒選分類，至少要選 1 個";
}
function markPreset(){
  var v = +$("qcount").value;
  Array.prototype.forEach.call($("presets").children, function(b){ b.classList.toggle("on", +b.getAttribute("data-n") === v); });
}
function setCount(n){ $("qcount").value = n; markPreset(); if (isHost()){ S.count = n; pushState(); } }
[10, 15, 20, 30, 50].forEach(function(n){
  var b = document.createElement("button"); b.type = "button"; b.textContent = n + " 題"; b.setAttribute("data-n", n);
  b.addEventListener("click", function(){ setCount(n); $("setup-err").textContent = ""; });
  $("presets").appendChild(b);
});
$("qcount").addEventListener("change", function(){ setCount(Math.max(10, Math.floor(+$("qcount").value) || 10)); });
$("count-minus").addEventListener("click", function(){ setCount(Math.max(10, (+$("qcount").value || 10) - 1)); });
$("count-plus").addEventListener("click", function(){ setCount((+$("qcount").value || 10) + 5); });
$("cat-all").addEventListener("click", function(){ if (isHost()){ S.cats = CATS.map(function(){ return true; }); pushState(); } });
$("cat-none").addEventListener("click", function(){ if (isHost()){ S.cats = CATS.map(function(){ return false; }); pushState(); } });
$("btn-start").addEventListener("click", function(){ if (isHost()) hostStart(); });
$("btn-again").addEventListener("click", function(){ if (isHost()) hostAgain(); });
$("btn-end").addEventListener("click", function(){ if (isHost() && confirm("確定要提早結束這一局嗎？目前分數直接結算。")) hostEnd("房主提早結束了這一局"); });
["btn-leave", "btn-leave2", "btn-leave3"].forEach(function(id){
  $(id).addEventListener("click", function(){
    if (S && S.status === "playing" && inRoster(myId) && !confirm("確定離開？你的分數會被移除。")) return;
    leaveRoom();
  });
});
$("btn-copy").addEventListener("click", function(){
  var link = roomLink(R.code);
  (navigator.clipboard ? navigator.clipboard.writeText(link) : Promise.reject()).then(function(){ toast("已複製連結，貼到 LINE 給朋友"); }, function(){ prompt("複製這個連結：", link); });
});
$("btn-share").addEventListener("click", function(){
  var link = roomLink(R.code);
  if (navigator.share) navigator.share({ title: "搶答知識題 多人版", text: "來跟我搶答！房號 " + R.code, url: link }).catch(function(){});
  else $("btn-copy").click();
});

/* =================== 畫面 =================== */
function render(){
  if (!R){ showScreen("lobby"); return; }
  if (!S){ showScreen("room"); renderRoomWaiting(); return; }
  if (S.status === "lobby") renderRoom();
  else if (S.status === "playing") renderGame();
  else renderResult();
}
function renderRoomWaiting(){
  $("room-players").innerHTML = '<div class="empty">連線中…</div>';
  $("host-setup").classList.add("hidden"); $("guest-wait").classList.remove("hidden");
  $("guest-settings").textContent = "正在連到房間 " + R.code + "…";
}
function renderRoom(){
  showScreen("room");
  var list = presentList();
  $("pcount").textContent = list.length + "/" + MAX;
  $("room-players").innerHTML = list.map(function(p){
    return '<div class="pl">' + avatarHtml(p.id, p.av) + '<span class="nm">' + esc(p.name) + '</span>' +
      (p.id === S.hostId ? '<span class="badge">房主</span>' : "") + (p.id === myId ? '<span class="me">（你）</span>' : "") + '</div>';
  }).join("");
  $("btn-share").classList.toggle("hidden", !navigator.share);
  var host = isHost();
  $("host-setup").classList.toggle("hidden", !host);
  $("guest-wait").classList.toggle("hidden", host);
  if (host){
    renderCats();
    if (document.activeElement !== $("qcount")){ $("qcount").value = S.count; markPreset(); }
  } else {
    var cats = CATS.filter(function(_, i){ return S.cats[i]; }).map(function(c){ return c.name; });
    $("guest-settings").textContent = "房主：" + nameOf(S.hostId) + "。目前設定：" + (cats.length === 9 ? "全部分類" : cats.join("、") || "（未選）") + "，" + S.count + " 題。";
  }
}
var PIPS = { 0: [], 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
function drawDice(n){
  var on = PIPS[n] || [];
  $("dice-pips").innerHTML = [0, 1, 2, 3, 4, 5, 6, 7, 8].map(function(i){ return '<span class="pip' + (on.indexOf(i) >= 0 ? " on" : "") + '"></span>'; }).join("");
}
var rollAnim = null;
function animateRoll(n){
  clearInterval(rollAnim);
  var el = $("dice"); el.classList.add("rolling"); sfx.dice();
  var spins = 0;
  rollAnim = setInterval(function(){
    drawDice(1 + Math.floor(Math.random() * 6));
    if (++spins >= 9){ clearInterval(rollAnim); rollAnim = null; el.classList.remove("rolling"); drawDice(n);
      $("dice-result").textContent = "丟出 " + n + " 點！本題分數 ×" + n; }
  }, 90);
}
function renderStrip(){
  var q = S.q;
  $("strip").innerHTML = S.roster.slice().sort(function(a, b){ return b.score - a.score; }).map(function(p){
    var cls = "chip-p";
    if (q && q.answering === p.id) cls += " answering";
    if (q && q.locked.indexOf(p.id) >= 0 && q.phase !== "reveal") cls += " locked";
    if (q && q.designated && q.pick === p.id) cls += " picked";
    return '<div class="' + cls + '" data-pid="' + p.id + '">' + avatarHtml(p.id, p.av) +
      '<span><span class="nm">' + esc(p.name) + (p.id === myId ? "（你）" : "") + (p.id === S.hostId ? " 👑" : "") + '</span>' +
      '<span class="sc num">' + p.score + '</span></span></div>';
  }).join("");
}
function renderGame(){
  showScreen("game");
  var q = S.q, me = rosterP(myId), spectator = !me, host = isHost();
  $("spectator").classList.toggle("hidden", !spectator);
  $("btn-end").classList.toggle("hidden", !host);
  $("hud-q").textContent = (q ? q.n : 0) + " / " + S.total;
  $("hud-score").textContent = me ? me.score : "觀戰";
  $("progress-fill").style.width = (S.completed / S.total * 100) + "%";
  renderStrip();
  if (!q) return;
  var qq = QUESTIONS[q.idx];
  var phaseKey = q.n + ":" + q.phase + ":" + q.round + ":" + q.locked.length;
  var phaseChanged = phaseKey !== L.lastPhaseKey; L.lastPhaseKey = phaseKey;
  /* 標籤與題目 */
  var badge = $("phase-badge");
  var labels = { buzz: q.round > 1 ? "搶答權轉移！" : "搶答時間", answer: q.designated ? "指定作答" : "作答時間", dice: "指定題：點名丟骰子", roll: "丟骰子中…", reveal: "公布答案" };
  badge.textContent = labels[q.phase] || "";
  badge.classList.toggle("designated", q.designated && q.phase !== "reveal");
  var meta = '<span>' + CATS[qq[0]].name + '</span><span>難度：' + DIFF[qq[1]] + '（' + BASE[qq[1]] + ' 分）</span>';
  var diceKnown = q.dice && (q.phase === "answer" || q.phase === "reveal");
  if (q.designated) meta += '<span class="mul">' + (diceKnown ? "骰子倍率 ×" + q.dice : "指定題：骰子決定倍率") + '</span>';
  $("q-meta").innerHTML = meta;
  $("question").textContent = qq[3];
  /* 狀態列 */
  var status = "";
  if (q.phase === "buzz"){
    if (q.locked.length) status = q.locked.map(nameOf).join("、") + " 答錯，其他人可以搶！";
  } else if (q.phase === "answer"){
    status = q.answering === myId ? "輪到你作答！" : (nameOf(q.answering) + " 正在作答…");
  } else if (q.phase === "dice" || q.phase === "roll"){
    status = q.pick === myId ? "被點名的是你！" : ("點名：" + nameOf(q.pick) + " 丟骰子");
  }
  $("status-line").textContent = status;
  /* 搶答 */
  var buzzKey = q.n + ":" + q.round;
  if (q.phase === "buzz" && buzzKey !== L.buzzKey){ L.buzzKey = buzzKey; L.openedAt = Date.now(); L.buzzed = false; }
  var canBuzz = q.phase === "buzz" && me && q.locked.indexOf(myId) < 0;
  $("buzz-wrap").classList.toggle("hidden", q.phase !== "buzz");
  var bb = $("btn-buzz");
  bb.disabled = !canBuzz || L.buzzed;
  bb.textContent = !me ? "觀戰中" : q.locked.indexOf(myId) >= 0 ? "已出局" : L.buzzed ? "已按！" : "搶答";
  $("buzz-hint").textContent = !me ? "這一題你在觀戰" : q.locked.indexOf(myId) >= 0 ? "這題你答錯了，等其他人搶" : "最快按的人先答；答錯換下一個人搶";
  /* 骰子 */
  var showDice = q.designated && q.phase !== "buzz";
  $("dice-wrap").classList.toggle("hidden", !showDice || q.phase === "reveal");
  $("btn-dice").classList.toggle("hidden", !(q.phase === "dice" && q.pick === myId));
  if (q.phase === "dice" && phaseChanged){ drawDice(0); $("dice-result").textContent = q.pick === myId ? "按「丟骰子」！丟幾點分數就乘幾倍（答錯也加倍扣）" : "等 " + nameOf(q.pick) + " 丟骰子…"; }
  if (q.phase === "roll" && L.rolledFor !== q.n){ L.rolledFor = q.n; $("dice-result").textContent = ""; animateRoll(q.dice); }
  if (q.phase === "answer" && q.designated && !rollAnim){ drawDice(q.dice); $("dice-result").textContent = "丟出 " + q.dice + " 點！本題分數 ×" + q.dice; }
  /* 選項：作答者看得到；公布時大家都看得到 */
  var showOpts = (q.phase === "answer" && q.answering === myId) || q.phase === "reveal";
  $("options").classList.toggle("hidden", !showOpts);
  if (showOpts) renderOptions(q, qq);
  /* 公布 */
  if (q.phase === "reveal") renderReveal(q, qq); else $("reveal-slot").innerHTML = "";
  /* 音效 */
  if (phaseChanged){
    if (q.phase === "answer") sfx.buzz();
    if (q.phase === "reveal"){ if (q.winner) (q.winner === myId ? sfx.good() : sfx.buzz()); else if (q.outcomes.length) sfx.bad(); }
  }
}
function renderOptions(q, qq){
  var wrongOpts = q.outcomes.filter(function(o){ return o.kind === "wrong"; }).map(function(o){ return o.opt; });
  var html = q.perm.map(function(src, i){
    var cls = "opt", dis = "";
    if (q.phase === "reveal"){
      dis = "disabled";
      if (src === 0) cls += " correct"; else if (wrongOpts.indexOf(i) >= 0) cls += " wrong"; else cls += " dim";
    } else if (wrongOpts.indexOf(i) >= 0){ cls += " eliminated"; dis = "disabled"; }
    return '<button type="button" class="' + cls + '" data-opt="' + i + '" ' + dis + '><span class="letter">' + "ABCD"[i] + '</span><span>' + esc(qq[4 + src]) + '</span></button>';
  }).join("");
  if ($("options").getAttribute("data-k") === html) return;
  $("options").setAttribute("data-k", html);
  $("options").innerHTML = html;
  Array.prototype.forEach.call($("options").children, function(btn){
    btn.addEventListener("click", function(){ chooseOpt(+btn.getAttribute("data-opt")); });
  });
}
function chooseOpt(i){
  var q = S && S.q;
  if (!q || q.phase !== "answer" || q.answering !== myId) return;
  Array.prototype.forEach.call($("options").children, function(b){ b.disabled = true; });
  sendIntent({ type: "answer", qn: q.n, opt: i });
}
function outcomeText(o, names){
  var n = (names && names[o.id]) || nameOf(o.id);
  var k = o.kind === "correct" ? "答對" : o.kind === "timeout" ? "逾時" : "答錯";
  return esc(n) + " " + k + " " + (o.pts > 0 ? "+" : "") + o.pts;
}
function renderReveal(q, qq){
  var verdict, color = "#fff";
  if (q.voided) verdict = "這題作廢（有人離線）";
  else if (q.winner){ verdict = (q.winner === myId ? "你" : nameOf(q.winner)) + " 答對了！"; color = "#6ee7b7"; }
  else if (q.outcomes.length) verdict = "沒有人答對";
  else verdict = "沒有人搶答";
  var html = '<div class="reveal-box"><span class="verdict" style="color:' + color + '">' + esc(verdict) + '</span>' +
    (q.outcomes.length ? '<div>' + q.outcomes.map(function(o){ return outcomeText(o); }).join("　") + '</div>' : "") +
    '<div>正確答案：<b>' + esc(qq[4]) + '</b></div>' +
    '<div class="src">來源：Open Trivia Database · ' + esc(SRCS[qq[2]]) + '<br>英文原文：' + esc(qq[8]) + '（正解：' + esc(qq[9]) + '）</div></div>';
  if ($("reveal-slot").getAttribute("data-k") !== html){ $("reveal-slot").setAttribute("data-k", html); $("reveal-slot").innerHTML = html; }
}
function renderResult(){
  showScreen("result");
  var rank = S.roster.slice().sort(function(a, b){ return b.score - a.score; });
  var top = rank[0];
  $("res-title").textContent = S.endMsg || "本局結束";
  $("res-winner").textContent = top ? top.name : "-";
  $("res-sub").textContent = top ? ("冠軍 " + top.score + " 分") : "";
  var pos = 0, last = null;
  $("res-rank").innerHTML = rank.map(function(p, i){
    if (p.score !== last){ pos = i + 1; last = p.score; }
    var medal = pos === 1 ? "🥇" : pos === 2 ? "🥈" : pos === 3 ? "🥉" : pos;
    return '<div class="rank-row' + (p.id === myId ? " me" : "") + '"><span class="pos">' + medal + '</span>' + avatarHtml(p.id, p.av) +
      '<span>' + esc(p.name) + '<br><small style="color:var(--muted)">答對 ' + p.right + '・答錯 ' + p.wrong + '</small></span><span class="sc">' + p.score + '</span></div>';
  }).join("") || '<div class="sub">沒有玩家</div>';
  $("res-review").innerHTML = S.review.map(function(r, i){
    var qq = QUESTIONS[r.idx];
    var res = r.voided ? "作廢" : r.outcomes.some(function(o){ return o.kind === "correct"; }) ? "有人答對" : r.outcomes.length ? "沒人答對" : "沒人搶答";
    return '<details class="review-item"><summary>第 ' + (i + 1) + ' 題' + (r.designated ? "（指定題 ×" + r.dice + "）" : "") + '：' + esc(qq[3]) + '</summary><div class="body">' +
      '<div>正確答案：<b class="ok">' + esc(qq[4]) + '</b>（' + res + '）</div>' +
      (r.outcomes.length ? '<div>' + r.outcomes.map(function(o){ return '<span class="rv-out ' + (o.kind === "correct" ? "ok" : "no") + '">' + outcomeText(o, r.names) + '</span>'; }).join("") + '</div>' : "") +
      '<div class="src">' + CATS[qq[0]].name + '・' + DIFF[qq[1]] + '・' + esc(SRCS[qq[2]]) + '<br>英文原文：' + esc(qq[8]) + '（正解：' + esc(qq[9]) + '）</div></div></details>';
  }).join("");
  $("btn-again").classList.toggle("hidden", !isHost());
  $("again-hint").textContent = isHost() ? "按「再玩一局」大家會一起回到房間。" : "等房主按「再玩一局」。";
}

/* ---------- 計時顯示 ---------- */
setInterval(function(){
  if (!S || S.status !== "playing" || !S.q) return;
  var q = S.q, remain = Math.max(0, L.deadline - Date.now()), sec = Math.ceil(remain / 1000);
  var showTimer = q.phase !== "roll";
  $("timer-num").textContent = showTimer ? sec : "–";
  $("timer-fill").style.width = (L.dur ? remain / L.dur * 100 : 0) + "%";
  var danger = remain <= 3000 && (q.phase === "buzz" || q.phase === "answer");
  $("timer-num").classList.toggle("danger", danger); $("timer-fill").classList.toggle("danger", danger);
  if (danger && sec !== L.lastTick && sec > 0 && (q.phase === "buzz" || q.answering === myId)){ L.lastTick = sec; sfx.tick(); }
}, 100);

/* ---------- 搶答 / 骰子 ---------- */
function doBuzz(){
  var q = S && S.q;
  if (!q || q.phase !== "buzz" || L.buzzed || !inRoster(myId) || q.locked.indexOf(myId) >= 0) return;
  L.buzzed = true;
  sendIntent({ type: "buzz", qn: q.n, round: q.round, react: Date.now() - L.openedAt });
  $("btn-buzz").disabled = true; $("btn-buzz").textContent = "已按！";
}
$("btn-buzz").addEventListener("click", doBuzz);
$("btn-dice").addEventListener("click", function(){
  var q = S && S.q; if (!q || q.phase !== "dice" || q.pick !== myId) return;
  $("btn-dice").classList.add("hidden");
  sendIntent({ type: "roll", qn: q.n });
});
document.addEventListener("keydown", function(e){
  if (curScreen !== "game" || e.target.tagName === "INPUT") return;
  if (e.code === "Space"){ e.preventDefault(); doBuzz(); }
  var m = { "1": 0, "2": 1, "3": 2, "4": 3, a: 0, b: 1, c: 2, d: 3 }[e.key.toLowerCase()];
  if (m != null) chooseOpt(m);
});

/* ---------- 啟動 ---------- */
(function boot(){
  var code = (params.get("room") || "").toUpperCase();
  joinLobby();
  if (code && /^[A-Z0-9]{4,5}$/.test(code)){
    if (myName()) enterRoom(code, false);
    else {
      $("join-target").classList.remove("hidden");
      $("join-target").innerHTML = '朋友邀你加入房間 <b class="num">' + esc(code) + '</b>，輸入暱稱後按下面的按鈕。<button class="btn-start" id="btn-join-link" type="button">加入房間 ' + esc(code) + '</button>';
      $("btn-join-link").addEventListener("click", function(){ if (needName()) enterRoom(code, false); });
      $("nick").focus();
    }
  }
})();
if (DEBUG) window.__qb = { get S(){ return S; }, get R(){ return R; }, myId: myId, QUESTIONS: QUESTIONS };
