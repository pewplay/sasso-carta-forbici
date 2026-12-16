// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// sasso-carta-forbici online relay, finto Firebase semantica RTDB vera, diretto off.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 700 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('sasso-carta-forbici:muted', '1'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logs.push(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logs.push(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2500);

  const dom = p => p.evaluate(() => ({
    score: document.getElementById('sb-name-l').textContent + ' ' +
      document.getElementById('sb-score-l').textContent + ' — ' +
      document.getElementById('sb-score-r').textContent + ' ' +
      document.getElementById('sb-name-r').textContent,
    round: document.getElementById('hud-round').textContent,
    streak: document.getElementById('hud-streak').textContent,
    hint: document.getElementById('hint').textContent,
    result: document.getElementById('result').textContent,
    pick0: document.getElementById('pick-0').textContent,
    pick1: document.getElementById('pick-1').textContent,
    hist: document.querySelectorAll('#history .hist').length,
    canPick: ![...document.querySelectorAll('.pick')].every(b => b.disabled),
    panel: !document.getElementById('overlay').classList.contains('hidden'),
    panelText: document.getElementById('ov-text').textContent,
    panelPrimary: document.getElementById('ov-primary').textContent,
  }));

  console.log('join HOST', JSON.stringify(await dom(host)));
  console.log('join GUEST', JSON.stringify(await dom(guest)));

  // scripted throws per match: [hostPick, guestPick] 0 rock 1 paper 2 scissors
  async function playMatch(label, throws, timeoutMs) {
    const t0 = Date.now();
    let idx = 0, pickedRound = '';
    let privacyChecked = false;
    while (Date.now() - t0 < timeoutMs) {
      const h = await dom(host), g = await dom(guest);
      if (h.panel && g.panel && /wins the match/.test(h.panelText + g.panelText)) {
        console.log(label, 'ms', Date.now() - t0, 'throws played', idx);
        console.log(label, 'HOST', JSON.stringify(h));
        console.log(label, 'GUEST', JSON.stringify(g));
        return { h, g, idx, privacyChecked };
      }
      const roundKey = h.round;
      if (idx < throws.length && h.canPick && g.canPick && pickedRound !== roundKey) {
        pickedRound = roundKey;
        const [hp, gp] = throws[idx];
        await host.click('.pick[data-pick="' + hp + '"]');
        await sleep(700);
        // privacy: guest must see only Sealed, never the host throw name
        const gMid = await dom(guest);
        if (!privacyChecked) {
          privacyChecked = true;
          console.log(label, 'privacy guest view after host sealed:', JSON.stringify({ pick0: gMid.pick0, pick1: gMid.pick1, hint: gMid.hint }));
          if (gMid.pick0 !== 'Sealed ✓') console.log(label, 'PRIVACY FAIL pick0 =', gMid.pick0);
        }
        await guest.click('.pick[data-pick="' + gp + '"]');
        idx++;
        await sleep(600);
        const hR = await dom(host), gR = await dom(guest);
        console.log(label, 'throw', idx, 'HOST', hR.score, '|', hR.result, '| hist', hR.hist, '|| GUEST', gR.score, '|', gR.result, '| hist', gR.hist);
      }
      await sleep(300);
    }
    console.log(label, 'TIMEOUT', JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    return null;
  }

  // match1: draw, then host rock beats guest scissors x4 (streak bonus on 3rd win -> 5)
  const m1 = await playMatch('match1', [[0, 0], [0, 2], [0, 2], [0, 2], [0, 2]], 120000);
  let m2 = null, rematchStarted = false;
  if (m1) {
    await guest.click('#ov-primary'); // guest accepts first
    await sleep(800);
    const gWait = await dom(guest);
    console.log('rematch guest waiting panel:', gWait.panel, '|', gWait.panelText);
    await host.click('#ov-primary');
    for (let i = 0; i < 40 && !rematchStarted; i++) {
      const h = await dom(host), g = await dom(guest);
      rematchStarted = !h.panel && !g.panel && /Throw 1/.test(h.round) && /Throw 1/.test(g.round)
        && h.hist === 0 && g.hist === 0 && /0 — 0/.test(h.score) && /0 — 0/.test(g.score);
      if (!rematchStarted) await sleep(300);
    }
    console.log('rematch started (Throw 1, 0-0, history empty both):', rematchStarted,
      JSON.stringify(await dom(host)), JSON.stringify(await dom(guest)));
    if (rematchStarted) {
      // match2 played to the end: guest paper beats host rock x4 (bonus -> 5)
      m2 = await playMatch('match2', [[0, 1], [0, 1], [0, 1], [0, 1]], 120000);
    }
  }

  const ok = !!(m1 && m2 && rematchStarted
    && /You 5 — 0 Rival/.test(m1.h.score) && /Rival 5 — 0 You/.test(m1.g.score)
    && /You 0 — 5 Rival/.test(m2.h.score) && /Rival 0 — 5 You/.test(m2.g.score)
    && m1.h.hist === 5 && m1.g.hist === 5 && m2.h.hist === 4 && m2.g.hist === 4);
  console.log('mirrored complete:', ok);
  console.log('ERRORS', logs.length);
  logs.forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && logs.length === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.forEach(l => console.log(l)); process.exit(2); });
