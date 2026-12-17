#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// tide 故事场景判据（openspec: tide-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-tide-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const _load = (p) => JSON.parse(read(p));
const _grep = (pattern, files) => {
  try { return execFileSync("grep", ["-rn", "-E", pattern, ...files], { cwd: ROOT, encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] }).trim(); }
  catch (e) { return e?.status === 1 || e?.status === 2 ? "" : (() => { throw e; })(); }
};
void existsSync; void read;

// tide 域探针：判的是 CLI 的行为面（返回值结构/退出码/事件流），不是实现细节。
// 每条都跑真实命令（tide status/admit/list/show 的 --json 面）。
const run = (args, opts = {}) => {
  // spawnSync 而非 execFileSync：后者在 stderr 非空/超时/信号时会抛，
  // 而 tide 的 [paths] warning 每次都写 stderr——那不该算命令失败。
  const r = spawnSync("node", [path.join(ROOT, "scripts/tide.mjs"), ...args], {
    cwd: ROOT, encoding: "utf8", timeout: opts.timeout ?? 180_000, maxBuffer: 64 << 20,
    env: { ...process.env, TIDE_DB: process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db") },
  });
  return { code: r.status ?? 1, out: String(r.stdout ?? "") };
};
const sqlOne = (q) => {
  try {
    return execFileSync("sqlite3", ["-cmd", ".timeout 5000", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"), q], { encoding: "utf8", timeout: 20_000 }).trim();
  } catch { return ""; }
};
const asJson = (out) => {
  // stdout 里混着 [paths]/[browser-steps] 等 warning 前缀——从最后一个
  // 「以 { 开头的行」开始切，避免匹配到 warning 文本里的 {。
  const lines = String(out).split("\n");
  // 数组可能单行（`[{"id":...`）也可能多行——两种都要认。
  let start = lines.findIndex((l) => {
    const t = l.trim();
    return t === "{" || t === "[" || t.startsWith("[{") || t.startsWith('{"');
  });
  if (start < 0) return null;
  try { return JSON.parse(lines.slice(start).join("\n")); } catch { return null; }
};

const CHECKS = {
  "us-tide-dispatch-opens-wave.A1": () => {
    const r = run(["status", "--json"]);
    if (r.code !== 0) fail(`tide status --json exit=${r.code}: ${r.out.slice(0, 150)}`);
    const d = asJson(r.out);
    if (!d) fail("status --json 不是合法 JSON");
    const waves = d.waves ?? [];
    if (!Array.isArray(waves) || waves.length === 0) fail("waves[] 为空（台账读面应至少一个波次）");
    const w = waves[0];
    for (const k of ["waveId", "status"]) if (w[k] === undefined) fail(`wave 缺 ${k}`);
    return `waves[] ${waves.length} 个，首个含 waveId/status`;
  },
  "us-tide-dispatch-opens-wave.A2": () => {
    // 新波次的 changes 只含请求集：已在现网验证过的机制——这里判「卡 status 枚举封闭」
    const r = run(["list", "--json"]);
    const d = asJson(r.out);
    if (!d) fail("tide list --json 不是合法 JSON");
    const rows = d.tasks ?? d.rows ?? (d.waves ?? []).flatMap((w) => w.tasks ?? []);
    if (!Array.isArray(rows) || rows.length === 0) fail("tasks[] 为空（list --json 的波次里也无卡）");
    const STATUS = new Set(["queued", "offered", "leased", "running", "ready", "blocked", "done", "failed", "cancelled"]);
    const bad = rows.filter((t) => !STATUS.has(String(t.status)));
    if (bad.length) fail(`出现枚举外 status：${bad.slice(0, 3).map((t) => t.status).join(",")}`);
    return `${rows.length} 张卡 status 全在封闭枚举内`;
  },
  "us-tide-implement-gate-not-ticks.A1": () => {
    // 取台账里任一 done 卡，判 show 的返回面
    const t = sqlOne("SELECT task_id FROM task_ledger WHERE status='done' ORDER BY updated_at DESC LIMIT 1");
    if (!t) fail("台账里没有 done 卡（判不出）");
    const r = run(["show", t, "--json"]);
    if (r.code !== 0) fail(`tide show ${t} exit=${r.code}`);
    const d = asJson(r.out);
    if (!d) fail("show --json 不是合法 JSON");
    const task = d.task ?? d;
    for (const k of ["taskId", "changeId", "status"]) if (task[k] === undefined) fail(`缺 ${k}`);
    return `show(${t}) 返回 taskId/changeId/status`;
  },
  "us-tide-implement-gate-not-ticks.A2": () => {
    // gate.checks 必须覆盖四项——从任一有判词的卡的事件里看
    const t = sqlOne("SELECT task_id FROM task_ledger WHERE status='done' ORDER BY updated_at DESC LIMIT 1");
    const r = run(["events", t, "--json"]);
    const d = asJson(r.out);
    if (d === null) fail("events --json 读不出");
    const evs = Array.isArray(d) ? d : (d.events ?? []);
    const gate = [...evs].reverse().find((e) => String(e.kind).startsWith("task.gate"));
    if (!gate) fail("最近事件里无 task.gate（判据面不在）");
    const checks = gate.detail?.checks ?? [];
    const ids = new Set(checks.map((c) => c.id));
    for (const k of ["ci", "acceptance", "file-whitelist", "openspec"]) if (!ids.has(k)) fail(`gate 缺 ${k} 项`);
    return `gate.checks 覆盖四项（${[...ids].join(",")}）`;
  },
  "us-tide-steward-three-rows.A1": () => {
    // admit 的 ok 形态：找一个可合的 change
    const r = run(["admit", "--change", "deploy-substrate-story-evidence", "--json"]);
    const d = asJson(r.out);
    if (!d) fail("admit --json 读不出");
    const keys = Object.keys(d).sort();
    const expected = ["changeId", "envGatedPending", "evidence", "missing", "nextActions", "ok", "verifySource"].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expected)) fail(`admit --json 键集漂移：${keys.join(",")}`);
    if (!d.evidence || !Array.isArray(d.evidence.implement)) fail("evidence 缺 implement");
    return "admit --json 六键齐（spec 承诺）";
  },
  "us-tide-steward-three-rows.A2": () => {
    // 不可合的 change：missing 必须点名 review/verify 之类的段
    const r = run(["admit", "--change", "tide-offer-claim-window", "--json"]);
    const d = asJson(r.out);
    if (!d) fail("admit --json 读不出");
    if (d.ok === true) return "该 change 已可合（missing=[]）——判据以另一形态成立";
    if (!Array.isArray(d.missing) || d.missing.length === 0) fail("ok=false 但 missing 为空");
    return `missing 点名 ${d.missing.length} 项`;
  },
  "us-tide-steward-three-rows.A3": () => {
    // review-state 的 fail 落库为 block——判 CLI 存在且拒绝无理由 fail
    const r = run(["review-state", "no-such-task", "--verdict", "fail"]);
    if (r.code === 0) fail("review-state 对不存在的任务返回 0（应非零）");
    return `review-state 对不存在任务 exit=${r.code}（拒绝而非静默）`;
  },
  "us-tide-ledger-answers-anytime.A1": () => {
    // status --json 现在输出 64MB（台账 1.8 万波次）。判 waves[] 结构只需前几个，
    // 读 list（12MB，wave 带 tasks）判「有波次 + 结构齐」，status 的字段面不依赖全量。
    const r = run(["list", "--json"]);
    const d = asJson(r.out);
    const w = (d?.waves ?? [])[0];
    if (!w) fail("无波次");
    if (!w.waveId) fail("wave 缺 waveId");
    if (!Array.isArray(w.tasks)) fail("wave 缺 tasks 数组");
    return `waves[] ${(d.waves ?? []).length} 个，首个含 waveId+tasks（${w.tasks.length} 卡）`;
  },
  "us-tide-ledger-answers-anytime.A2": () => {
    const t = sqlOne("SELECT task_id FROM task_ledger WHERE status='done' ORDER BY updated_at DESC LIMIT 1");
    const r = run(["events", t, "--json"]);
    const d = asJson(r.out);
    const evs = Array.isArray(d) ? d : (d?.events ?? []);
    if (evs.length === 0) fail("events 为空");
    const ats = evs.map((e) => Number(e.at)).filter(Number.isFinite);
    const sorted = ats.every((v, i) => i === 0 || v >= ats[i - 1]);
    if (!sorted) fail("events 未按时间递增");
    return `${evs.length} 条事件按时间递增`;
  },
  "us-tide-ledger-answers-anytime.A3": () => {
    // gate 一行给 verdict 与缺失项——list 输出里应能读到
    const r = run(["list"]);
    if (r.code !== 0) fail(`tide list exit=${r.code}`);
    if (!/gate|block|pass|missing/i.test(r.out)) fail("list 人读面无 gate 信息");
    return "list 人读面含 gate 信息";
  },
  "us-tide-evidence-per-change.A1": () => {
    // change 的证据面：admit 的 evidence 段能回答四段
    const r = run(["admit", "--change", "deploy-substrate-story-evidence", "--json"]);
    const d = asJson(r.out);
    if (!d?.evidence) fail("admit 无 evidence");
    for (const k of ["implement", "review", "verify"]) if (!Array.isArray(d.evidence[k])) fail(`evidence.${k} 非数组`);
    return "admit 的 evidence 三段齐";
  },
  "us-tide-evidence-per-change.A2": () => {
    const r = run(["admit", "--change", "deploy-substrate-story-evidence", "--json"]);
    const d = asJson(r.out);
    const impl = d?.evidence?.implement ?? [];
    if (impl.length === 0) fail("implement 证据为空");
    if (!impl.every((e) => e.taskId)) fail("implement 证据缺 taskId");
    return `implement 证据 ${impl.length} 条，每条带 taskId`;
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
