#!/usr/bin/env node
// 小研直播链路 · 一键体检  ——  node live-stage/ops/doctor.mjs（仓内版：根目录相对 ops/.. 解析，可用 LIVE_STAGE_ROOT 覆盖）
// 给「本机豆包 / 人」用：一条命令看清 进程/端口/语料/弹幕/大脑/大模型/看板 七项状态，不用全盘找。
// 只读，不改任何东西。退出码 0=全绿，1=有异常项。
import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const ROOT = process.env.LIVE_STAGE_ROOT || STAGE;
const OUT = path.join(ROOT, "out");
const issues = [];
const notes = [];

const pad = (s, n) => String(s).padEnd(n, " ");
function line(ok, tag, text) {
  console.log(`  ${ok === true ? "✓" : ok === false ? "✗" : "·"} [${tag}] ${text}`);
}

function psJson(script) {
  try {
    const out = execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 25000 }).replace(/^\uFEFF/, "").trim();
    if (!out) return [];
    const j = JSON.parse(out);
    return Array.isArray(j) ? j : [j];
  } catch (e) { return []; }
}

function tailFile(file, bytes = 150000) {
  try {
    const st = fs.statSync(file);
    const len = Math.min(bytes, st.size);
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    return buf.toString("utf8");
  } catch (e) { return ""; }
}

function portOpen(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v) => { try { s.destroy(); } catch (e) {} resolve(v); };
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
    s.setTimeout(1500, () => done(false));
  });
}

async function httpJson(url, ms = 3000) {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) { return null; }
}

const now = new Date();
const ts = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`;
console.log(`\n== 小研直播链路体检 ${ts} ==  (${ROOT})`);

// 1) 进程
const procs = psJson(`$o=@(); Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='python.exe' OR Name='obs64.exe'" | ForEach-Object { $g=Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; $o += [pscustomobject]@{ pid=$_.ProcessId; name=$_.Name; cmd=[string]$_.CommandLine; session=[int]$g.SessionId } }; $o | ConvertTo-Json -Compress`);
const findP = (re) => procs.find((p) => re.test(p.cmd || ""));
const server = findP(/server\.mjs/);
const brain = findP(/brain\.mjs/);
const board = findP(/board\.mjs/);
const fetcher = findP(/run_fetcher\.py/);
const obs = procs.find((p) => /^obs64/i.test(p.name || ""));
console.log("\n[1] 进程");
line(!!server, "server", server ? `pid ${server.pid}` : "未运行 → 跑 restart-server.ps1");
if (!server) issues.push(`server(8787) 没在跑 → powershell -ExecutionPolicy Bypass -File ${STAGE}\\ops\\restart-server.ps1`);
line(!!brain, "brain", brain ? `pid ${brain.pid} session=${brain.session}${brain.session === 1 ? "（有声 ✓）" : "（不是交互会话，播不出声音！要 schtasks /Run /TN fd-live-brain）"}` : "未运行 → 跑 restart-brain.ps1");
if (!brain) issues.push(`brain 没在跑 → 跑 ${STAGE}\\ops\\restart-brain.ps1（必须走计划任务 fd-live-brain 才是 session 1，才有声音）`);
else if (brain.session !== 1) issues.push(`brain 在 session ${brain.session}，不是 session 1，声音出不来 → 跑 ${STAGE}\\ops\\restart-brain.ps1`);
line(!!board, "board", board ? `pid ${board.pid}` : "未运行 → run-board.bat");
line(!!fetcher, "fetcher", fetcher ? `pid ${fetcher.pid}` : `未运行 → 跑 ${STAGE}\\ops\\restart-fetcher.ps1`);
if (!fetcher) issues.push(`fetcher 没在跑 → 跑 ${STAGE}\\ops\\restart-fetcher.ps1（收不到弹幕）`);
line(!!obs, "OBS", obs ? `pid ${obs.pid}` : "未运行");
if (!obs) notes.push("OBS 没在跑：开播前需要 OBS 起来并开虚拟摄像头");

// 2) 端口
console.log("\n[2] 端口");
const ports = await Promise.all([8787, 8788, 8790, 4455].map((p) => portOpen(p)));
const names = ["server 8787", "board 8788", "hall 8790(可不用)", "OBS ws 4455"];
ports.forEach((ok, i) => line(i === 2 ? null : ok, "port", `${names[i]} ${ok ? "通" : "不通"}`));
if (!ports[0]) issues.push("8787 端口不通（舞台页打不开）");

// 3) 语料
console.log("\n[3] 语料 / 待补 / 语音缓存");
try {
  const active = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "active.json"), "utf8"));
  const cfile = active.live || active.meeting;
  const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, "content", "corpora", cfile), "utf8"));
  const fus = tailFile(path.join(ROOT, "followups.jsonl")).split(/\r?\n/).filter(Boolean);
  let ttsN = 0; try { ttsN = fs.readdirSync(path.join(ROOT, "cache", "tts")).filter((f) => f.endsWith(".mp3")).length; } catch (e) {}
  line(true, "语料", `live 生效 ${cfile} · v${corpus.version} · ${corpus.items.length} 条`);
  line(fus.length < 15, "待补", `${fus.length} 条未回填（看板 http://127.0.0.1:8788/ 右上「待补」里可一键转成正式条目）`);
  line(null, "语音", `tts 缓存 ${ttsN} 条`);
} catch (e) {
  line(false, "语料", "读取失败: " + e.message); issues.push("语料读不出来: " + e.message);
}

// 4) 弹幕 / fetcher 状态
console.log("\n[4] 弹幕与 fetcher");
try {
  const dlines = tailFile(path.join(ROOT, "danmaku.jsonl")).split(/\r?\n/).filter(Boolean);
  const last = dlines.length ? JSON.parse(dlines[dlines.length - 1]) : null;
  if (last && last.ts) {
    const age = Math.round((Date.now() - last.ts) / 1000);
    line(age < 300, "最近弹幕", `${age}s 前 · ${last.user}：${String(last.text).slice(0, 40)}`);
  } else line(null, "最近弹幕", "还没有（还没收到过弹幕）");
  const flog = tailFile(path.join(OUT, "fetcher.log"), 40000).split(/\r?\n/).filter((l) => /supervisor|CHAT|已结束/.test(l));
  const lastSup = flog.filter((l) => /supervisor/.test(l)).slice(-2).join(" | ");
  line(null, "fetcher 日志", lastSup ? lastSup.slice(0, 160) : "（无 supervisor 行，可能还是老版 fetcher）");
  if (/未开播/.test(lastSup)) notes.push("fetcher 显示「未开播」：等开播后它会自动检测并连上（不用手动重启）");
} catch (e) { line(false, "弹幕", e.message); }

// 5) 大脑状态
console.log("\n[5] 大脑最近处理");
try {
  const blog = tailFile(path.join(OUT, "brain.log"), 200000).split(/\r?\n/);
  const lastD = [...blog].reverse().find((l) => /^\[danmaku\]/.test(l));
  const lastL = [...blog].reverse().find((l) => /^\[llm\]/.test(l));
  line(null, "最近一条", lastD ? lastD.slice(0, 150) : "（日志里还没有 [danmaku] 行）");
  line(null, "LLM 分派", lastL ? lastL.slice(0, 150) : "（还没有走过大模型分派）");
  const st = JSON.parse(fs.readFileSync(path.join(ROOT, "state.json"), "utf8"));
  line(null, "state.json", `kind=${st.kind || "-"} speaking=${st.speaking} updated=${st.updatedAt ? new Date(st.updatedAt).toLocaleTimeString("zh-CN", { hour12: false }) : "-"}`);
  const errs = blog.filter((l) => /^\[err\]|^\[play\] exit=(?!0)|spawn UNKNOWN/.test(l)).slice(-3);
  if (errs.length) { line(null, "最近错误", errs.join(" || ").slice(0, 220)); }
} catch (e) { line(false, "state.json", e.message); }

// 6) 大模型通道
console.log("\n[6] 大模型分派 / 兜底通道");
try {
  const routerPath = [path.join(STAGE, "server", "llm-router.mjs"), path.join(STAGE, "llm-router.mjs"), path.join(ROOT, "llm-router.mjs")].find((p) => fs.existsSync(p)) || path.join(STAGE, "server", "llm-router.mjs");
  const m = await import(pathToFileURL(routerPath).href);
  const cfg = m.getConfig();
  line(cfg.enabled, "配置", `llm.env: enabled=${cfg.enabled ? 1 : 0} base=${cfg.baseUrl || "未填"} model=${cfg.model} keylen=${cfg.apiKey.length} timeout=${cfg.timeoutMs}ms`);
  if (!cfg.enabled || !cfg.baseUrl || !cfg.apiKey) {
    issues.push(`llm.env 没配好（${ROOT}\\config\\llm.env：LLM_BASE_URL / LLM_API_KEY / LLM_MODEL）→ 此时大模型分派直接跳过，退化为固定语料+待补`);
  } else {
    const p = await m.ping();
    line(p.ok, "ping", p.ok ? `通 ${p.ms}ms · ${p.sample}` : `不通：${p.error}（用时 ${p.ms}ms）`);
    if (!p.ok) issues.push("大模型网关现在不通：" + p.error + " → 关键词没命中的弹幕会先等 ~" + Math.round(cfg.timeoutMs / 1000) + "s 超时再回落待补（之后 90s 熔断直接回落）；网关恢复后自动生效，不用重启");
  }
  const audit = tailFile(path.join(OUT, "llm-audit.jsonl"), 20000).split(/\r?\n/).filter(Boolean).slice(-3);
  if (audit.length) {
    for (const a of audit) {
      try { const j = JSON.parse(a); line(null, "audit", `${new Date(j.ts).toLocaleTimeString("zh-CN", { hour12: false })} 「${String(j.text).slice(0, 18)}」→ ${j.route}${j.item ? ":" + j.item : ""} via=${j.via} ${j.ms}ms`); } catch (e) {}
    }
  }
} catch (e) { line(false, "llm-router", e.message); issues.push("llm-router.mjs 加载失败: " + e.message); }

// 7) 看板
console.log("\n[7] 语料看板");
const bs = await httpJson("http://127.0.0.1:8788/api/state");
if (bs && bs.ok) line(true, "看板", `http://127.0.0.1:8788/ 在线 · 待补 ${(bs.followups || []).length} 条`);
else { line(false, "看板", "http://127.0.0.1:8788 不通 → 跑 run-board.bat"); issues.push(`看板 8788 不通 → cmd /c ${STAGE}\\ops\\run-board.bat（后台 node board.mjs）`); }

// 结论
console.log("\n== 结论 ==");
if (!issues.length) {
  console.log("  ✓ 全部正常" + (notes.length ? "（" + notes.join("；") + "）" : ""));
} else {
  console.log(`  ✗ ${issues.length} 项要处理：`);
  issues.forEach((x, i) => console.log(`  ${i + 1}. ${x}`));
  if (notes.length) console.log("  提示：" + notes.join("；"));
}
console.log("  更多说明见 live-stage/ONBOARD.md\n");
process.exitCode = issues.length ? 1 : 0;
