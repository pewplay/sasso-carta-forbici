'use strict';
/* Rock Paper Scissors by PewPlay — original turn-based duel.
   Modes: vs Computer (Easy random, Normal/Hard learn your habits),
   2 players on one device (secret sealed picks, pass and play),
   Online (common lobby). Online throws are sealed: each player first sends
   a hash commitment of their throw, and only when both commitments are in
   does anyone reveal, so neither side can react to the other. The host
   arbitrates and broadcasts the state. Turn-based: no realtime netcode.
   Zero-bar HUD (Tank Duel standard, adapted): mode panel top-left,
   big scoreboard top-centre, red fullscreen + pause/sound top-right
   (also in the menu), mini ping bottom-left online only. Tap a token
   to throw: no extra touch buttons needed. */
(function () {
  var GAME_ID = 'sasso-carta-forbici';
  var TARGET = 5;
  var NAMES = ['Rock', 'Paper', 'Scissors'];
  var ICONS = ['#i-rock', '#i-paper', '#i-scissors'];
  var VERBS = { '0-2': 'Rock crushes scissors', '2-1': 'Scissors cut paper', '1-0': 'Paper covers rock' };

  var startEl = document.getElementById('start');
  var stageEl = document.getElementById('stage');
  var overlayEl = document.getElementById('overlay');
  var hudModeEl = document.getElementById('hud-mode');
  var hudModeName = document.getElementById('hud-mode-name');
  var scoreEl = document.getElementById('scoreboard');
  var sbSideL = document.getElementById('sb-side-l'), sbSideR = document.getElementById('sb-side-r');
  var sbNameL = document.getElementById('sb-name-l'), sbNameR = document.getElementById('sb-name-r');
  var sbScoreL = document.getElementById('sb-score-l'), sbScoreR = document.getElementById('sb-score-r');
  var pingEl = document.getElementById('ping'), pingMs = document.getElementById('ping-ms');
  var btnPause = document.getElementById('btn-pause'), btnFs = document.getElementById('btn-fullscreen');
  var hudScore = document.getElementById('hud-score');
  var hudRound = document.getElementById('hud-round');
  var hudStreak = document.getElementById('hud-streak');
  var resultEl = document.getElementById('result');
  var hintEl = document.getElementById('hint');
  var historyEl = document.getElementById('history');
  var nextBtn = document.getElementById('btn-next');
  var recordEl = document.getElementById('record');
  var pickBtns = Array.prototype.slice.call(document.querySelectorAll('.pick'));
  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(GAME_ID + ':' + k);
      localStorage.setItem(GAME_ID + ':' + k, v);
    } catch (e) { return null; }
  }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function counter(p) { return (p + 1) % 3; }              // the throw that beats p
  function throwWinner(a, b) {                              // 0, 1, or 2 for a draw
    if (a === b) return 2;
    if (a < 0) return 1;
    if (b < 0) return 0;
    return a === counter(b) ? 0 : 1;
  }
  function sealHash(pick, salt, round) {
    var s = pick + ':' + salt + ':' + round, h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  /* ---------- sound (generated, no files) ---------- */
  var audio = null, muted = store('muted') === '1';
  function beep(freq, dur, type, vol, slideTo) {
    if (muted) return;
    try {
      if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
      if (audio.state === 'suspended') audio.resume();
      var o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime;
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(vol || 0.1, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }
  var sClick = function () { beep(520, 0.06, 'triangle', 0.06); };
  var sSeal = function () { beep(240, 0.1, 'square', 0.07, 160); };
  var sTick = function () { beep(700, 0.05, 'triangle', 0.05); };
  var sWin = function () { [523, 659, 784].forEach(function (f, i) { setTimeout(function () { beep(f, 0.22, 'triangle', 0.09); }, i * 110); }); };
  var sLose = function () { beep(330, 0.3, 'triangle', 0.09, 196); };
  var sDraw = function () { beep(440, 0.16, 'sine', 0.08); };

  /* ---------- state ---------- */
  var mode = 'cpu';               // cpu | duo | online
  var level = clamp(parseInt(store('level') || '1', 10) || 0, 0, 2);
  var playing = false, paused = false, panelOpen = false;
  var S = null;                   // match state
  var picker = 0;                 // duo: whose secret pick it is
  var cpuPick = 0;                // decided before the player throws
  var timers = [];
  var counted = false;

  /* online */
  var room = null, mySlot = 0, stateSeq = 0, appliedSeq = 0;
  var myCommit = null;            // {round, pick, salt, hash, revealed}
  var hostCommits = {}, hostReveals = {};
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var netRtt = null;   // mini ping readout, online only

  function after(sec, fn) { timers.push({ t: sec, fn: fn }); }
  function resetMatch() {
    S = {
      round: 1, scores: [0, 0], streaks: [0, 0], history: [],
      phase: 'pick', picks: [null, null], sealed: [false, false],
      last: null, over: false, winner: -1
    };
    picker = 0; counted = false; timers = [];
    myCommit = null; hostCommits = {}; hostReveals = {};
    if (mode === 'cpu') cpuPick = aiThrow();
  }
  function names() {
    if (mode === 'cpu') return ['You', 'CPU'];
    if (mode === 'duo') return ['Player 1', 'Player 2'];
    return mySlot === 0 ? ['You', 'Rival'] : ['Rival', 'You'];
  }
  function canPick() {
    if (!playing || !S || S.over || paused || panelOpen || S.phase !== 'pick') return false;
    if (mode === 'online') return !(myCommit && myCommit.round === S.round);
    return true;
  }

  /* ---------- computer opponent ---------- */
  function aiThrow() {
    var past = S.history.map(function (h) { return h.p[0]; });
    if (level === 0 || !past.length) return (Math.random() * 3) | 0;
    var predicted = null;
    if (level === 2 && past.length >= 2) {
      // Markov: what did the player throw after their last throw, before?
      var last = past[past.length - 1], trans = [0, 0, 0], seen = 0;
      for (var i = 0; i + 1 < past.length; i++) {
        if (past[i] === last) { trans[past[i + 1]]++; seen++; }
      }
      if (seen) predicted = trans.indexOf(Math.max(trans[0], trans[1], trans[2]));
    }
    if (predicted === null) {
      var freq = [0, 0, 0];
      past.forEach(function (p) { freq[p]++; });
      predicted = freq.indexOf(Math.max(freq[0], freq[1], freq[2]));
    }
    var trust = level === 2 ? 0.85 : 0.65;
    return Math.random() < trust ? counter(predicted) : (Math.random() * 3) | 0;
  }

  /* ---------- rendering ---------- */
  function setToken(side, icon, label) {
    document.getElementById('use-' + side).setAttribute('href', icon);
    document.getElementById('pick-' + side).textContent = label;
  }
  var LEVEL_NAMES = ['Easy', 'Normal', 'Hard'];
  function syncChrome() {
    var inGame = playing;
    hudModeEl.classList.toggle('hidden', !inGame);
    scoreEl.classList.toggle('hidden', !inGame);
    btnPause.classList.toggle('hidden', !inGame);
    var ping = inGame && mode === 'online' && netRtt != null;
    pingEl.classList.toggle('hidden', !ping);
    if (ping) {
      var ms = Math.round(netRtt);
      pingMs.textContent = ms + ' ms';
      pingEl.className = ms <= 150 ? '' : ms <= 400 ? 'warn' : 'bad';
    }
  }
  function updateUI() {
    if (!S) return;
    var n = names();
    document.getElementById('name-0').textContent = n[0];
    document.getElementById('name-1').textContent = n[1];
    hudModeName.textContent = mode === 'cpu' ? 'vs Computer · ' + LEVEL_NAMES[level]
      : mode === 'duo' ? '2 players' : 'Online';
    sbNameL.textContent = n[0]; sbNameR.textContent = n[1];
    sbScoreL.textContent = S.scores[0]; sbScoreR.textContent = S.scores[1];
    var revealNow = (S.phase === 'reveal' || S.over) && S.last;
    var active = revealNow ? (S.last.winner === 2 ? -1 : S.last.winner)
      : mode === 'cpu' ? 0
      : mode === 'duo' ? picker
      : (myCommit && myCommit.round === S.round ? 1 - mySlot : mySlot);
    sbSideL.classList.toggle('turn', active === 0);
    sbSideR.classList.toggle('turn', active === 1);
    syncChrome();
    hudScore.textContent = 'streak of 3: +1 ★';
    hudRound.textContent = S.over ? 'Match over' : 'Throw ' + S.round + ' · first to ' + TARGET;
    hudStreak.textContent = 'Streak ★ ' + S.streaks[0] + '–' + S.streaks[1];
    var reveal = (S.phase === 'reveal' || S.over) && S.last;
    [0, 1].forEach(function (side) {
      var el = document.getElementById('side-' + side);
      el.classList.toggle('winner', !!reveal && S.last.winner === side);
      el.classList.toggle('loser', !!reveal && S.last.winner !== 2 && S.last.winner !== side);
      if (reveal) {
        var p = S.last.picks[side];
        setToken(side, p >= 0 ? ICONS[p] : '#i-sealed', p >= 0 ? NAMES[p] : 'Broken seal');
      } else if (S.sealed[side]) {
        setToken(side, '#i-sealed', 'Sealed ✓');
      } else {
        setToken(side, '#i-sealed', '?');
      }
    });
    var ok = canPick();
    pickBtns.forEach(function (b) {
      b.disabled = !ok;
      var mine = mode === 'online' && myCommit && myCommit.round === S.round && +b.dataset.pick === myCommit.pick;
      var duoMine = mode === 'duo' && S.sealed[0] && picker === 1 && false;
      b.classList.toggle('chosen', !!(mine || duoMine));
    });
    nextBtn.classList.toggle('hidden', !(mode !== 'online' && S.phase === 'reveal' && !S.over));
    hintEl.textContent = hintText();
    historyEl.innerHTML = S.history.slice(-12).map(function (h) {
      var mark = h.w === 2 ? '<span class="wd">=</span>' : '<span class="w' + h.w + '">' + (h.w + 1) + '</span>';
      return '<span class="hist" title="' + NAMES[h.p[0]] + ' vs ' + NAMES[h.p[1]] + '">' +
        '<svg aria-hidden="true"><use href="' + ICONS[h.p[0]] + '"/></svg>' + mark +
        '<svg aria-hidden="true"><use href="' + ICONS[h.p[1]] + '"/></svg></span>';
    }).join('');
    stageEl.setAttribute('aria-label', 'Duel arena. ' + n[0] + ' ' + S.scores[0] + ' — ' + S.scores[1] + ' ' + n[1] + '. ' + resultEl.textContent);
  }
  function hintText() {
    if (!S || S.over) return '';
    if (S.phase === 'reveal') return mode === 'online' ? 'Next throw in a moment…' : 'Press Enter for the next throw';
    if (S.phase === 'shake') return '';
    if (mode === 'cpu') return 'Pick your throw — rock, paper or scissors';
    if (mode === 'duo') return 'Player ' + (picker + 1) + ', seal your throw (the other player looks away!)';
    if (myCommit && myCommit.round === S.round) return S.sealed[1 - mySlot] ? 'Opening the seals…' : 'Sealed ✓ — waiting for your rival to throw';
    return 'Pick your throw — it stays sealed until both are in';
  }

  /* ---------- round resolution (shared by every mode) ---------- */
  function resolveRound(picks) {
    var w = throwWinner(picks[0], picks[1]);
    var bonus = 0;
    if (w !== 2) {
      S.scores[w] += 1;
      S.streaks[w] += 1;
      S.streaks[1 - w] = 0;
      if (S.streaks[w] % 3 === 0) { bonus = 1; S.scores[w] += 1; }
    }
    S.last = { round: S.round, picks: picks.slice(), winner: w, bonus: bonus };
    if (picks[0] >= 0 && picks[1] >= 0) S.history.push({ p: picks.slice(), w: w });
    S.phase = 'reveal';
    if (Math.max(S.scores[0], S.scores[1]) >= TARGET && S.scores[0] !== S.scores[1]) {
      S.over = true;
      S.winner = S.scores[0] > S.scores[1] ? 0 : 1;
    }
    resultEl.textContent = resultText(w, picks, bonus);
    if (mode === 'cpu') recordThrow(w);
    var youWon = mode === 'duo' ? null : (mode === 'cpu' ? w === 0 : w === mySlot);
    if (w === 2) sDraw(); else if (youWon || mode === 'duo') sWin(); else sLose();
    updateUI();
  }
  function resultText(w, picks, bonus) {
    var n = names();
    if (w === 2) return 'Both threw ' + NAMES[picks[0]].toLowerCase() + ' — draw, throw again.';
    var verb = picks[0] >= 0 && picks[1] >= 0 ? VERBS[picks[w] + '-' + picks[1 - w]] : 'A broken seal loses the throw';
    var who = mode === 'duo' ? n[w] + ' wins the throw!' :
      (mode === 'cpu' ? w === 0 : w === mySlot) ? 'You win the throw!' :
      (mode === 'cpu' ? 'CPU wins the throw.' : 'Rival wins the throw.');
    return verb + ' — ' + who + (bonus ? ' Streak bonus +1 ★' : '');
  }
  function recordThrow(w) {
    var k = w === 0 ? 'throwW' : w === 1 ? 'throwL' : 'throwD';
    store(k, String((parseInt(store(k) || '0', 10) || 0) + 1));
    var best = parseInt(store('bestStreak') || '0', 10) || 0;
    if (S.streaks[0] > best) store('bestStreak', String(S.streaks[0]));
  }
  function shakeThenReveal(picks) {
    S.phase = 'shake';
    resultEl.textContent = '';
    updateUI();
    var toks = [document.getElementById('token-0'), document.getElementById('token-1')];
    if (reduced) { after(0.08, function () { resolveRound(picks); afterReveal(); }); return; }
    toks.forEach(function (t) { t.classList.add('shaking'); });
    ['Rock…', 'Paper…', 'Scissors…'].forEach(function (word, i) {
      after(i * 0.22, function () { resultEl.textContent = word; sTick(); });
    });
    after(0.7, function () {
      toks.forEach(function (t) { t.classList.remove('shaking'); });
      resolveRound(picks);
      afterReveal();
    });
  }
  function afterReveal() {
    if (S.over) after(1.0, matchOver);
    else nextBtn.focus();
  }
  function nextThrow() {
    if (!S || S.over || S.phase !== 'reveal') return;
    S.round++;
    S.picks = [null, null];
    S.sealed = [false, false];
    S.last = null;
    S.phase = 'pick';
    picker = 0;
    resultEl.textContent = '';
    if (mode === 'cpu') cpuPick = aiThrow();
    updateUI();
  }
  function matchOver() {
    var n = names();
    var youWon = mode === 'duo' ? null : (mode === 'cpu' ? S.winner === 0 : S.winner === mySlot);
    if (mode === 'cpu' && !counted) {
      counted = true;
      var k = youWon ? 'wins' : 'losses';
      store(k, String((parseInt(store(k) || '0', 10) || 0) + 1));
      updateRecord();
    }
    if (youWon) sWin();
    var title = mode === 'duo' ? n[S.winner] + ' wins the match!' :
      youWon ? 'You win the match!' : (mode === 'cpu' ? 'CPU wins the match' : 'Rival wins the match');
    showPanel('Match over', title + '  ' + S.scores[0] + ' — ' + S.scores[1] +
      (mode === 'online' ? '\nPlay again if your rival agrees too.' : ''),
      'Play again', function () { hidePanel(); if (mode === 'online') requestRematch(); else startLocal(mode); },
      'Main menu', openMenu);
  }

  /* ---------- picking (offline) ---------- */
  function humanPick(p) {
    if (!canPick()) return;
    sSeal();
    if (mode === 'online') { onlinePick(p); return; }
    if (mode === 'cpu') {
      S.picks = [p, cpuPick];
      S.sealed = [true, true];
      shakeThenReveal(S.picks.slice());
      return;
    }
    // duo: secret sealed picks, pass and play
    S.picks[picker] = p;
    S.sealed[picker] = true;
    updateUI();
    if (picker === 0) {
      showPanel('Sealed ✓', 'Player 1 has sealed a throw.\nPass the device to Player 2 — no peeking!',
        "I'm Player 2", function () { hidePanel(); picker = 1; updateUI(); },
        'Main menu', openMenu);
    } else {
      shakeThenReveal(S.picks.slice());
    }
  }

  /* ---------- online: sealed throws, host arbitrates ---------- */
  function onlinePick(p) {
    var salt = Math.random().toString(36).slice(2, 10);
    myCommit = { round: S.round, pick: p, salt: salt, hash: sealHash(p, salt, S.round), revealed: false };
    updateUI();
    if (room.isHost) hostReceiveCommit(0, S.round, myCommit.hash);
    else sendToHost({ k: 'commit', round: S.round, hash: myCommit.hash });
  }
  function sendToHost(msg) {
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function snapshot() {
    return {
      seq: ++stateSeq, round: S.round, scores: S.scores, streaks: S.streaks,
      phase: S.phase, sealed: S.sealed, last: S.last,
      over: S.over, winner: S.winner, history: S.history.slice(-12)
    };
  }
  function broadcast() { if (room) room.replaceState(snapshot()); }
  function hostReceiveCommit(slot, round, hash) {
    if (!room || !room.isHost || round !== S.round || S.phase !== 'pick' || S.over) return;
    if (hostCommits[slot]) return;
    hostCommits[slot] = hash;
    S.sealed[slot] = true;
    if (hostCommits[0] && hostCommits[1]) {
      S.phase = 'open';               // both sealed: now, and only now, reveals
      broadcast();
      hostReceiveReveal(0, S.round, myCommit.pick, myCommit.salt);
    } else broadcast();
    updateUI();
  }
  function hostReceiveReveal(slot, round, pick, salt) {
    if (!room || !room.isHost || round !== S.round || S.phase !== 'open') return;
    if (hostReveals[slot] !== undefined) return;
    var valid = pick >= 0 && pick <= 2 && sealHash(pick, salt, round) === hostCommits[slot];
    hostReveals[slot] = valid ? pick : -1;    // a broken seal loses the throw
    if (hostReveals[0] === undefined || hostReveals[1] === undefined) return;
    resolveRound([hostReveals[0], hostReveals[1]]);
    broadcast();
    if (S.over) { after(1.0, matchOver); return; }
    after(3.4, function () {                  // host advances both screens together
      if (mode !== 'online' || !room || S.over) return;
      S.round++;
      S.picks = [null, null];
      S.sealed = [false, false];
      S.last = null;
      S.phase = 'pick';
      myCommit = null; hostCommits = {}; hostReveals = {};
      resultEl.textContent = '';
      broadcast();
      updateUI();
    });
  }
  function applySnapshot(snap) {
    if (!snap || snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }  // host is authoritative
    appliedSeq = snap.seq;
    var wasOver = S.over, prevRound = S.round;
    S.round = snap.round; S.scores = snap.scores.slice(); S.streaks = snap.streaks.slice();
    S.phase = snap.phase; S.sealed = snap.sealed.slice(); S.last = snap.last;
    S.over = snap.over; S.winner = snap.winner; S.history = snap.history || [];
    if (snap.round !== prevRound) { myCommit = null; resultEl.textContent = ''; }
    if (S.phase === 'reveal' && S.last) {
      resultEl.textContent = resultText(S.last.winner, S.last.picks, S.last.bonus);
      if (S.last.winner === 2) sDraw();
      else if (S.last.winner === mySlot) sWin(); else sLose();
    }
    if (S.phase === 'open' && myCommit && myCommit.round === S.round && !myCommit.revealed) {
      myCommit.revealed = true;
      sendToHost({ k: 'reveal', round: S.round, pick: myCommit.pick, salt: myCommit.salt });
    }
    if (!snap.over && panelOpen && againMe) hidePanel();   // rematch started (before updateUI: panelOpen disables the pick buttons)
    updateUI();
    if (snap.over && !wasOver) after(1.0, matchOver);
    if (!snap.over) { againMe = false; againPeer = false; }
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Match over', 'Waiting for your rival to accept the rematch…', 'Waiting…', function () {}, 'Leave match', openMenu);
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    resetMatch();
    resultEl.textContent = '';
    broadcast();
    updateUI();
  }
  function startOnline(r) {
    room = r; mode = 'online'; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; waitingShown = false;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden');
    netRtt = null;
    hidePanel(); syncChrome();
    resetMatch();
    sendProbe('ping', performance.now());
    resultEl.textContent = '';
    updateUI();
    if (r.isHost) broadcast();
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      if (e.type === 'ping') { sendProbe('pong', e.d && e.d.t); return; }
      if (e.type === 'pong') { notePong(e.d && e.d.t); return; }
      if (e.type === 'commit') hostReceiveCommit(1, e.d.round, e.d.hash);
      else if (e.type === 'reveal') hostReceiveReveal(1, e.d.round, e.d.pick, e.d.salt);
      else if (e.type === 'again') { againPeer = true; checkRematch(); }
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      if (msg.k === 'ping') { sendProbe('pong', msg.t); return; }
      if (msg.k === 'pong') { notePong(msg.t); return; }
      if (msg.k === 'commit') hostReceiveCommit(1, msg.round, msg.hash);
      else if (msg.k === 'reveal') hostReceiveReveal(1, msg.round, msg.pick, msg.salt);
      else if (msg.k === 'again') { againPeer = true; checkRematch(); }
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the match.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The match was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 'online') return;
    showPanel('Online', text, 'Main menu', openMenu, 'Main menu', openMenu);
  }
  function sendProbe(k, t) {
    if (!room) return;
    var m = { k: k, t: t };
    try {
      if (!room.sendDirect(m, { reliable: true })) {
        var pr = room.send(k, m);
        if (pr && pr.catch) pr.catch(function () {});
      }
    } catch (e) { /* ping is best-effort */ }
  }
  function notePong(t) {
    if (!t) return;
    var rtt = performance.now() - t;
    netRtt = netRtt == null ? rtt : netRtt + (rtt - netRtt) * 0.4;
    syncChrome();
  }
  function leaveOnline() {
    netRtt = null; pingEl.classList.add('hidden');
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- screens ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, text, primary, pf, secondary, sf) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-text').textContent = text;
    var p = document.getElementById('ov-primary'), s = document.getElementById('ov-secondary');
    p.textContent = primary; s.textContent = secondary;
    primaryFn = pf; secondaryFn = sf;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!secondary || secondary === primary) ? 'none' : '';
    overlayEl.classList.remove('hidden'); panelOpen = true;
    p.focus();
  }
  function hidePanel() { overlayEl.classList.add('hidden'); panelOpen = false; paused = false; }
  document.getElementById('ov-primary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn(); });
  document.getElementById('ov-secondary').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn(); });

  function startLocal(m) {
    leaveOnline();
    mode = m; playing = true; paused = false;
    startEl.classList.add('hidden');
    stageEl.classList.remove('hidden');
    hidePanel(); syncChrome();
    resetMatch();
    resultEl.textContent = '';
    updateUI();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false; timers = [];
    hidePanel();
    stageEl.classList.add('hidden'); syncChrome();
    startEl.classList.remove('hidden');
    updateRecord();
  }
  function updateRecord() {
    var w = parseInt(store('wins') || '0', 10) || 0, l = parseInt(store('losses') || '0', 10) || 0;
    var best = parseInt(store('bestStreak') || '0', 10) || 0;
    recordEl.textContent = (w + l || best)
      ? 'Against the computer: ' + w + ' match win' + (w === 1 ? '' : 's') + ' · ' + l + ' loss' + (l === 1 ? '' : 'es') +
        (best ? ' · best streak ★' + best : '')
      : '';
  }
  function pauseGame() {
    if (!playing || panelOpen || (S && S.over)) return;
    if (mode === 'online') {
      showPanel('Paused', 'Online matches keep going — your rival can still throw.', 'Resume', hidePanel, 'Leave match', openMenu);
    } else {
      paused = true;
      showPanel('Paused', names()[0] + ' ' + S.scores[0] + ' — ' + S.scores[1] + ' ' + names()[1] + ' · Throw ' + S.round,
        'Resume', hidePanel, 'Main menu', openMenu);
    }
  }

  /* ---------- input ---------- */
  pickBtns.forEach(function (b) {
    b.addEventListener('click', function () { b.blur(); humanPick(+b.dataset.pick); });
  });
  nextBtn.addEventListener('click', function () { nextBtn.blur(); sClick(); nextThrow(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') {
      if (fsElement()) return;   // Esc exits fullscreen, no pause
      if (panelOpen && paused) { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && mode !== 'online' && S && S.phase === 'reveal' && !S.over && !panelOpen) {
      if (e.target && e.target.tagName === 'BUTTON') return;   // native button activation
      e.preventDefault(); nextThrow(); return;
    }
    var map = { r: 0, p: 1, s: 2, '1': 0, '2': 1, '3': 2 };
    var k = e.key.toLowerCase();
    if (k in map && canPick()) { e.preventDefault(); humanPick(map[k]); }
  });

  document.querySelectorAll('.seg-btn').forEach(function (b) {
    b.setAttribute('aria-pressed', String(+b.dataset.level === level));
    if (+b.dataset.level === level) b.classList.add('on');
    b.addEventListener('click', function () {
      level = +b.dataset.level; store('level', String(level)); sClick();
      document.querySelectorAll('.seg-btn').forEach(function (x) {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-pressed', String(x === b));
      });
      b.blur();
    });
  });
  document.getElementById('btn-cpu').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('cpu'); });
  document.getElementById('btn-duo').addEventListener('click', function (e) { e.currentTarget.blur(); sClick(); startLocal('duo'); });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online', gameTitle: 'Rock Paper Scissors', onReady: startOnline, onCancel: openMenu });
  });
  btnPause.addEventListener('click', function (e) { e.currentTarget.blur(); pauseGame(); });
  /* fullscreen: red button inside the game, also in the menu.
     iPhone Safari has no element fullscreen: the button stays hidden.
     If the request is refused (iframe without allowfullscreen) hide it. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() { soundBtn.setAttribute('aria-pressed', String(!muted)); soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on'); }
  soundBtn.addEventListener('click', function (e) { e.currentTarget.blur(); muted = !muted; store('muted', muted ? '1' : '0'); syncSound(); if (!muted) sClick(); });
  syncSound(); updateRecord();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 'online' && !panelOpen && !(S && S.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- main loop (timers + online heartbeat) ---------- */
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 'online')) {
      for (var i = timers.length - 1; i >= 0; i--) {
        timers[i].t -= dt;
        if (timers[i].t <= 0) { var fn = timers[i].fn; timers.splice(i, 1); fn(); }
      }
    }
    if (mode === 'online' && room && playing) {
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} sendProbe('ping', performance.now()); }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && S && !S.over) { leftAlone('Your rival lost the connection or closed the game.'); lastPeerSeen = now; }
      else if (silent > 9 && !panelOpen && S && !S.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting for your rival…', 'Keep waiting', hidePanel, 'Leave match', openMenu);
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
  }
  resetMatch();
  playing = false;
  syncChrome();
  requestAnimationFrame(frame);
})();
