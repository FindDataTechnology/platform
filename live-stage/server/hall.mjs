// 会场模式：投屏二维码 + 扫码匿名入场 + 小言（预生成方案 + 对话 + 留资）
// 端口 8790，绑定 0.0.0.0（局域网 / tailscale 可访问）
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
// live-stage/（server/ 的上一层）：默认根相对仓根解析，不写任何机器绝对路径。
const STAGE_ROOT = path.resolve(HERE, "..");
const ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;
const PORT = Number(process.env.HALL_PORT || 8790);
const IS_MAIN = (() => {
  try { return !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url); } catch (e) { return false; }
})();

// 公开基址：HALL_BASE 环境变量 > hall-config.json 的 publicBase。
// 两处都没有就抛错（进程非零退出、不监听端口）；任何分支都不回落内网地址字面值。
export function resolveHallBase(opts = {}) {
  const env = opts.env || process.env;
  const root = opts.root || ROOT;
  const fromEnv = typeof env.HALL_BASE === "string" ? env.HALL_BASE.trim() : "";
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "hall-config.json"), "utf8"));
    if (cfg && cfg.publicBase) return String(cfg.publicBase).trim().replace(/\/+$/, "");
  } catch (e) {}
  throw new Error("缺公开基址：请设置环境变量 HALL_BASE 或在 hall-config.json 写入 publicBase");
}

function basePathOf(hallBase) {
  try { return new URL(hallBase).pathname.replace(/\/+$/, ""); } catch (e) { return ""; }
}

// 公开可达性判定：只有公网可访问的地址才算「外网手机扫码能进场」（S-live-hall-public-join A1）。
// tailscale / 私网 / 回环 / 局域网主机名一律 publicReachable=false，场景判未达成（A2 应当红），不假装公开可达。
export function classifyHallBase(hallBase) {
  const raw = String(hallBase || "").trim();
  if (!raw) return { publicReachable: false, kind: "missing", reason: "缺公开基址" };
  let u;
  try { u = new URL(raw); } catch (e) { return { publicReachable: false, kind: "invalid", reason: "不是合法 URL" }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { publicReachable: false, kind: "invalid", reason: "协议不是 http/https" };
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) return { publicReachable: false, kind: "invalid", reason: "URL 缺主机名" };
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return { publicReachable: false, kind: "loopback", reason: "本地/局域网域名（" + host + "）" };
  }
  if (host.endsWith(".ts.net") || host.endsWith(".tailscale.net")) {
    return { publicReachable: false, kind: "tailscale", reason: "tailscale 域名（" + host + "）" };
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) {
    const p = host.split(".").map(Number);
    if (p.some((n) => n > 255)) return { publicReachable: false, kind: "invalid", reason: "非法 IPv4" };
    if (p[0] === 10 || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) || (p[0] === 192 && p[1] === 168)) {
      return { publicReachable: false, kind: "private", reason: "RFC1918 私网地址" };
    }
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) {
      return { publicReachable: false, kind: "tailscale", reason: "100.64/10 CGNAT（tailscale 内网段）" };
    }
    if (p[0] === 127) return { publicReachable: false, kind: "loopback", reason: "回环地址" };
    if (p[0] === 169 && p[1] === 254) return { publicReachable: false, kind: "linklocal", reason: "链路本地地址" };
    if (p[0] === 0) return { publicReachable: false, kind: "private", reason: "0.0.0.0/8 非公网" };
    return { publicReachable: true, kind: "public", reason: "公网 IPv4" };
  }
  if (host.includes(":")) {
    if (host === "::1") return { publicReachable: false, kind: "loopback", reason: "IPv6 回环" };
    if (/^fe[89ab]/.test(host)) return { publicReachable: false, kind: "linklocal", reason: "IPv6 链路本地" };
    if (/^f[cd]/.test(host)) return { publicReachable: false, kind: "private", reason: "IPv6 唯一本地地址（ULA）" };
    if (/^::ffff:/i.test(host)) {
      const v4 = host.slice(host.lastIndexOf(":") + 1);
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(v4)) return classifyHallBase("http://" + v4);
    }
    if (/^[23][0-9a-f]{3}:/.test(host)) return { publicReachable: true, kind: "public", reason: "公网 IPv6" };
    return { publicReachable: false, kind: "private", reason: "非公网 IPv6" };
  }
  if (!host.includes(".")) return { publicReachable: false, kind: "private", reason: "单标签主机名（局域网）" };
  return { publicReachable: true, kind: "public", reason: "域名" };
}

const PLANS = {
  founder: {
    label: "创业者 / 老板",
    title: "潮汐 Tide · 个人版工作台",
    bullets: [
      "已预置 3 个示例目标：市场调研 / 竞品跟踪 / 周报生成",
      "Goal Loop 自动拆解 → 执行 → 验收，全链路留证据",
      "1 台云端沙箱，30 分钟内看到首批结果",
    ],
    pct: 80,
  },
  dev: {
    label: "研发 / 架构师",
    title: "千面 FACET · 多 Harness 沙箱",
    bullets: [
      "1 个示例规格仓库（OpenSpec 规格驱动）",
      "多 Harness 分工：规划 / 编码 / 评审各司其职",
      "沙箱已就绪，可直接看 agent 交付的变更",
    ],
    pct: 75,
  },
  data: {
    label: "数据 / 投研",
    title: "看板橱窗 · 数据看板",
    bullets: [
      "3 个真实数据看板已预加载",
      "指标口径 + 数据源血缘可追溯",
      "换成你自己的数据，就能出第一版",
    ],
    pct: 70,
  },
  other: {
    label: "先随便看看",
    title: "寻数 · 通用体验包",
    bullets: [
      "产品总览 + 五分钟上手路径",
      "一个可以立即点开的示例任务",
      "聊两句我按你的需求改方案",
    ],
    pct: 60,
  },
};

export async function createHallApp(opts = {}) {
  const root = opts.root || ROOT;
  const hallBase = opts.hallBase || resolveHallBase({ root, env: opts.env });
  const reach = classifyHallBase(hallBase);
  const basePath = basePathOf(hallBase);
  const urlOf = (p) => basePath + p;
  const sessFile = path.join(root, "hall-sessions.json");
  const leadsFile = path.join(root, "hall-leads.jsonl");

  let sessions = {};
  try { sessions = JSON.parse(fs.readFileSync(sessFile, "utf8")); } catch (e) { sessions = {}; }
  function saveSessions() { try { fs.writeFileSync(sessFile, JSON.stringify(sessions, null, 2), "utf8"); } catch (e) {} }
  function saveLead(lead) { try { fs.appendFileSync(leadsFile, JSON.stringify(lead) + "\n", "utf8"); } catch (e) {} }
  function getSession(sid) {
    if (!sessions[sid]) sessions[sid] = { sid, identity: null, msgs: [], lead: null, createdAt: Date.now() };
    return sessions[sid];
  }

  function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }

const HOST_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>扫码入场</title>
<style>
html,body{margin:0;width:1080px;height:1920px;overflow:hidden;background:#060a16;color:#e6ebff;font-family:"PingFang SC","Microsoft YaHei",sans-serif}
.wrap{width:1080px;height:1920px;display:flex;flex-direction:column;align-items:center;position:relative}
.bg{position:absolute;inset:0;background:radial-gradient(900px 700px at 50% 0%,#16305c 0%,#060a16 70%)}
.k{position:relative;margin-top:120px;font-size:34px;letter-spacing:6px;color:#38e1c8}
h1{position:relative;margin:26px 0 0;font-size:96px;font-weight:800;letter-spacing:2px}
.sub{position:relative;margin-top:18px;font-size:40px;color:#9aa6d0}
.qr{position:relative;margin-top:70px;background:#fff;border-radius:40px;padding:36px}
.qr img{display:block;width:620px;height:620px}
.url{position:relative;margin-top:44px;font-size:38px;color:#9aa6d0}
.big{position:relative;margin-top:70px;font-size:56px;font-weight:700;color:#e6ebff}
.foot{position:relative;margin-top:auto;margin-bottom:80px;font-size:34px;color:#9aa6d0}
</style></head><body><div class="wrap"><div class="bg"></div>
<div class="k">寻数 FIND DATA · 潮汐 TIDE</div>
<h1>扫码入场</h1>
<div class="sub">小言已经为你备好一份方案草稿</div>
<div class="qr"><img src="${urlOf("/qr.png")}" alt="qr"/></div>
<div class="url">${esc(hallBase)}/join</div>
<div class="big" id="cnt">已入场 0 位</div>
<div class="foot">匿名即可对话 · 聊两句就知道能为你做什么</div>
</div>
<script>const urlOf=(p)=>'${basePath}' + p;setInterval(async()=>{try{const j=await (await fetch(urlOf('/api/stats'))).json();document.getElementById('cnt').textContent='已入场 '+j.count+' 位';}catch(e){}},2000)</script>
</body></html>`;

const JOIN_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>小言 · 寻数</title>
<style>
:root{--bg:#070c1a;--panel:#111938;--line:#25305a;--text:#e6ebff;--muted:#9aa6d0;--accent:#38e1c8}
*{box-sizing:border-box}html,body{margin:0;height:100%;background:var(--bg);color:var(--text);font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif}
header{padding:18px 20px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:10px}
.dot{width:10px;height:10px;border-radius:50%;background:var(--accent)}
.ttl{font-weight:700} .sub{color:var(--muted);font-size:13px;margin-left:auto}
main{padding:16px; display:flex;flex-direction:column;gap:12px;padding-bottom:90px}
.chip{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:10px 16px;margin:6px 8px 0 0;font-size:15px;cursor:pointer;background:var(--panel)}
.chip.on{border-color:var(--accent);color:var(--accent)}
.card{background:var(--panel);border:1px solid var(--line);border-radius:16px;padding:16px}
.card h3{margin:0 0 10px;font-size:17px}
.card li{margin:6px 0;font-size:14px;color:var(--text)} .card ul{padding-left:18px;margin:0}
.tag{font-size:12px;color:var(--accent);border:1px solid rgba(56,225,200,.45);border-radius:999px;padding:2px 10px;margin-left:8px}
.bar{height:6px;background:#1b2348;border-radius:99px;margin-top:12px;overflow:hidden}.bar i{display:block;height:100%;background:var(--accent)}
.msg{max-width:86%;padding:10px 14px;border-radius:14px;font-size:15px;line-height:1.55;white-space:pre-wrap}
.me{align-self:flex-end;background:#1e3a8a;border-bottom-right-radius:4px}
.ai{align-self:flex-start;background:var(--panel);border:1px solid var(--line);border-bottom-left-radius:4px}
footer{position:fixed;left:0;right:0;bottom:0;display:flex;gap:8px;padding:12px;background:rgba(7,12,26,.95);border-top:1px solid var(--line)}
input,button{font-size:16px} input{flex:1;background:var(--panel);border:1px solid var(--line);border-radius:12px;color:var(--text);padding:12px 14px;outline:none}
button{background:var(--accent);color:#06201b;border:0;border-radius:12px;padding:0 18px;font-weight:700}
.hide{display:none}
</style></head><body>
<header><span class="dot"></span><span class="ttl">小言 · 寻数</span><span class="sub">匿名 · 随时可以走</span></header>
<main id="main">
  <div id="step1">
    <div style="color:var(--muted);font-size:14px">先选一下你的身份，我把给你准备好的方案递上来</div>
    <div id="chips"></div>
  </div>
  <div id="step2" class="hide"></div>
  <div id="chat"></div>
</main>
<footer id="foot" class="hide"><input id="inp" placeholder="问问小言，比如：能接我们自己的数据吗？"/><button id="send">发送</button></footer>
<script>
const sid = 's_' + Math.random().toString(36).slice(2,10);
let identity = null, sentCount = 0;
const labels = {founder:"创业者 / 老板", dev:"研发 / 架构师", data:"数据 / 投研", other:"先随便看看"};
const chips = document.getElementById('chips');
Object.keys(labels).forEach(k=>{const d=document.createElement('span');d.className='chip';d.textContent=labels[k];d.onclick=()=>pick(k,d);chips.appendChild(d);});
async function pick(k, el){
  document.querySelectorAll('.chip').forEach(c=>c.classList.remove('on')); el.classList.add('on');
  identity = k;
  const r = await (await fetch(urlOf('/api/identity'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sid, identity:k})})).json();
  const p = r.plan;
  document.getElementById('step2').classList.remove('hide');
  document.getElementById('step2').innerHTML = '<div class="card"><h3>'+p.title+'<span class="tag">已为你预生成</span></h3><ul>'+p.bullets.map(b=>'<li>'+b+'</li>').join('')+'</ul><div class="bar"><i style="width:'+p.pct+'%"></i></div><div style="font-size:12px;color:var(--muted);margin-top:8px">方案草稿就绪度 '+p.pct+'% · 剩下的我们聊完就补上</div></div>';
  document.getElementById('foot').classList.remove('hide');
  addMsg('ai','我是小言。这份「'+p.title+'」是按'+labels[k]+'的口味先备好的，已经好了 '+p.pct+'%。你想先从哪儿看起？');
}
function addMsg(role, text){const d=document.createElement('div');d.className='msg '+(role==='me'?'me':'ai');d.textContent=text;document.getElementById('chat').appendChild(d);d.scrollIntoView({block:'end'});}
async function send(){
  const inp=document.getElementById('inp'); const t=inp.value.trim(); if(!t||!identity) return; inp.value='';
  addMsg('me',t); sentCount++;
  const r=await (await fetch(urlOf('/api/chat'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sid, text:t})})).json();
  addMsg('ai', r.reply);
  if(r.askLead && !document.getElementById('lead')){
    const d=document.createElement('div'); d.id='lead'; d.className='card';
    d.innerHTML='<h3>留个联系方式，这套方案和你一起留着</h3><div style="display:flex;gap:8px"><input id="lc" placeholder="手机号 / 微信 / 邮箱" style="flex:1;padding:10px;border-radius:10px;border:1px solid var(--line);background:#0b1226;color:var(--text)"/><button id="lb">留资</button></div>';
    document.getElementById('chat').appendChild(d);
    document.getElementById('lb').onclick=async()=>{const c=document.getElementById('lc').value.trim(); if(!c) return; const rr=await (await fetch(urlOf('/api/lead'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sid, contact:c})})).json(); d.innerHTML='<h3>收到 ✓</h3><div style="font-size:13px;color:var(--muted)">'+rr.reply+'</div>';};
  }
}
document.getElementById('send').onclick=send;
document.getElementById('inp').addEventListener('keydown',e=>{if(e.key==='Enter')send();});
</script></body></html>`;

  // 门面按本文件位置（源码树）解析：LIVE_STAGE_ROOT 可改运行态目录，但门面永远跟代码走。
  const facadeUrl = opts.facadeUrl || pathToFileURL(path.join(STAGE_ROOT, "ability", "intro-corpus", "index.mjs")).href;
  const { answer } = await import(facadeUrl);

  const server = http.createServer(async (req, res) => {
  const u = new URL(req.url || "/", "http://localhost");
  const rawPath = u.pathname;
  const p = basePath ? (rawPath.slice(basePath.length) || "/") : rawPath;
  const send = (code, type, body) => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
  const json = (o) => send(200, "application/json; charset=utf-8", JSON.stringify(o));
  const readBody = () => new Promise((resolve) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => { try { resolve(JSON.parse(b || "{}")); } catch (e) { resolve({}); } }); });
  if (basePath && !rawPath.startsWith(basePath + "/") && rawPath !== basePath) return send(404, "text/plain; charset=utf-8", "not found");

  try {
    if (p === "/qr.png") {
      const { default: QRCode } = await import("qrcode");
      const buf = await QRCode.toBuffer(hallBase + "/join", { width: 900, margin: 1 });
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      res.end(buf);
      return;
    }
    if (p === "/" || p === "/index.html") return send(200, "text/html; charset=utf-8", HOST_HTML);
    if (p === "/join") return send(200, "text/html; charset=utf-8", JOIN_HTML);
    if (p === "/api/leads") {
      const token = process.env.HALL_LEADS_TOKEN || "";
      if (token && (req.headers["x-hall-token"] || "") !== token) return send(401, "application/json; charset=utf-8", JSON.stringify({ error: "unauthorized" }));
      let rows = [];
      try { rows = fs.readFileSync(leadsFile, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)); } catch (e) {}
      const q = String(u.searchParams.get("q") || "").trim().toLowerCase();
      if (q) rows = rows.filter((r) => String(r.contact || "").toLowerCase().includes(q) || String(r.sid || "").toLowerCase().includes(q));
      const deduped = [];
      const seenKeys = new Set();
      for (const r of rows) {
        const k = String(r.sid || "") + "|" + String(r.contact || "").trim().toLowerCase();
        if (seenKeys.has(k)) continue;
        seenKeys.add(k);
        deduped.push(r);
      }
      return json({ count: deduped.length, raw: rows.length, leads: deduped });
    }
    if (p === "/api/stats") return json({ count: Object.values(sessions).filter((s) => s.identity).length, leads: Object.values(sessions).filter((s) => s.lead).length, publicReachable: reach.publicReachable, reachability: { kind: reach.kind, reason: reach.reason } });
    if (p === "/api/identity" && req.method === "POST") {
      const b = await readBody();
      const s = getSession(b.sid || "anon");
      s.identity = b.identity || "other";
      saveSessions();
      const plan = PLANS[s.identity] || PLANS.other;
      return json({ plan });
    }
    if (p === "/api/chat" && req.method === "POST") {
      const b = await readBody();
      const s = getSession(b.sid || "anon");
      const text = String(b.text || "");
      const r = answer(text, b.sid || "anon", "hall");
      const reply = (r && r.speech) || "这个问题问得好，我先记下来。你可以再细说一下你的场景，比如想看哪个产品、想接什么数据，我按你的情况给方案。";
      s.msgs.push({ role: "me", text, ts: Date.now() }, { role: "ai", text: reply, ts: Date.now() });
      saveSessions();
      const sentByMe = s.msgs.filter((m) => m.role === "me").length;
      return json({ reply, askLead: sentByMe >= 2 && !s.lead });
    }
    if (p === "/api/lead" && req.method === "POST") {
      const b = await readBody();
      const s = getSession(b.sid || "anon");
      const contact = String(b.contact || "").trim().slice(0, 80);
      if (!contact) return send(400, "application/json; charset=utf-8", JSON.stringify({ error: "contact_required" }));
      if (!s.lead) {
        s.lead = { contact, ts: Date.now(), identity: s.identity };
        saveLead({ sid: s.sid, ...s.lead });
        saveSessions();
        return json({ ok: true, duplicate: false, reply: "已登记。小言和这套方案会一起留在寻数，稍后主理人会联系你，也可以直接转成正式客户。" });
      }
      return json({ ok: true, duplicate: true, reply: "已登记过，不用重复留资。" });
    }
    return send(404, "text/plain; charset=utf-8", "not found");
  } catch (e) {
    return send(500, "text/plain; charset=utf-8", "ERR " + e.message);
  }
});

  return { server, hallBase, basePath, root, reachability: reach };
}

if (IS_MAIN) {
  const app = await createHallApp();
  app.server.listen(PORT, "0.0.0.0", () => {
    const actual = app.server.address().port;
    console.log("hall server listening on " + actual + " base=" + app.hallBase);
    if (!app.reachability.publicReachable) {
      console.log("hall PUBLIC ENTRY NOT ACHIEVED: " + app.reachability.kind + " — " + app.reachability.reason + "（外网手机扫不通，S-live-hall-public-join A2 判未达成）");
    } else {
      console.log("hall PUBLIC ENTRY ACHIEVED: " + app.reachability.kind + " — " + app.reachability.reason);
    }
  });
}
