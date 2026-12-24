import fs from 'node:fs';
const EVID = "/Users/chengsishi/finddata/paas-tide-pump-wt-drive-fix-judge-fix-package-test-faces-wt/openspec/changes/fix-judge-fix-package-test-faces/notes/evidence-20261223";
const OUT = `${EVID}/ego-fleets-verify-20261223-1210.png`;
const CHANGE = 'fix-judge-fix-package-test-faces';
const TASK = 'bl-fix-judge-fix-package-test-faces--verify';
const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
const page = list.find((t) => t.type === 'page' && /3155/.test(t.url || ''));
if (!page) { console.log('NO_3155_PAGE'); process.exit(3); }
console.log('PAGE', JSON.stringify({ title: page.title, url: page.url }));
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
ws.addEventListener('message', (ev) => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
const send = (method, params = {}) => new Promise((res) => { const n = ++id; pending.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
await send('Page.enable'); await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
const ev = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.result?.exceptionDetails) return { err: String(r.result.exceptionDetails.exception?.description || '').slice(0, 300) };
  return r.result?.result?.value;
};
if (!/fleets/.test(page.url)) { await send('Page.navigate', { url: 'http://127.0.0.1:3155/#/fleets' }); }
for (let i = 0; i < 40; i += 1) {
  const n = await ev('(document.body.innerText.match(/Verdict:|判词/g)||[]).length');
  if (n > 0) break;
  await new Promise((r) => setTimeout(r, 1000));
}
const stats = await ev(`(() => {
  const txt = document.body.innerText;
  const count = (s) => txt.split(s).length - 1;
  return {
    title: document.title, href: location.href, chars: txt.length,
    verdictBlock: count('Verdict: block') + count('判词: block'),
    verdictPass: count('Verdict: pass') + count('判词: pass'),
    verdictUnknown: count('Verdict: unknown') + count('判词: unknown'),
    hasAccount: /\\bAccount\\b|账号/.test(txt),
    hasThisChange: txt.includes(${JSON.stringify(CHANGE)}),
    hasVerifyTask: txt.includes(${JSON.stringify(TASK)}),
    hasVerifierPost: /tide-verifier|验证岗|verifier/i.test(txt),
  };
})()`);
console.log('READY', JSON.stringify(stats, null, 2));
const loc = await ev(`(async () => {
  const marker = ${JSON.stringify(TASK)};
  const all = [...document.querySelectorAll('*')];
  const hit = all.filter((n) => (n.textContent || '').includes(marker) && (n.innerText || '').trim().length > 30);
  hit.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length);
  const card = hit[0];
  if (!card) return { found: false, text: document.body.innerText.includes(marker) };
  card.scrollIntoView({ block: 'center' });
  await new Promise((r) => setTimeout(r, 500));
  const rect = card.getBoundingClientRect();
  return { found: true, rect: [rect.x, rect.y, rect.width, rect.height], text: (card.innerText || '').replace(/\\n+/g, ' | ').slice(0, 500) };
})()`);
console.log('LOCATE', JSON.stringify(loc));
await new Promise((r) => setTimeout(r, 400));
const shot = await send('Page.captureScreenshot', { format: 'png' });
if (shot.result?.data) { fs.writeFileSync(OUT, Buffer.from(shot.result.data, 'base64')); console.log('SHOT', OUT, fs.statSync(OUT).size); }
ws.close();