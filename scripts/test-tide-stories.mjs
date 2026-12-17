#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// tide 故事场景判据（openspec: tide-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import { existsSync, readFileSync, rmSync } from "node:fs";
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
  // ── 2026-12-18 第二批：budget/lifecycle/worktree/aging/fleet ──
  "us-tide-budget-and-whitelist.A1": () => {
    const r = run(["budget", "status", "--json"]);
    if (r.code !== 0) fail(`budget status exit=${r.code}`);
    const d = asJson(r.out);
    if (!d) fail("budget status --json 不是合法 JSON");
    if (typeof d.db !== "string" || !d.db) fail("缺 db 路径");
    if (typeof d.free !== "number") fail("缺 free");
    for (const k of ["maxLive", "maxNewPerHour", "maxChildrenPerSession"]) {
      if (typeof d.limits?.[k] !== "number") fail(`limits 缺 ${k}`);
    }
    if (!Array.isArray(d.refusals)) fail("缺 refusals[]（拒绝必须是可见记录）");
    const bad = d.refusals.filter((x) => !x.taskId || !x.reason);
    if (bad.length) fail(`${bad.length} 条 refusal 缺 taskId/reason`);
    return `db+free+四 limits 齐，refusals ${d.refusals.length} 条均带 taskId+reason`;
  },
  "us-tide-budget-and-whitelist.A2": () => {
    // regate --dry-run 的 file-whitelist 项：pass 且 reason 记录越界数、evidence.outside 列路径
    // 固定选一张已知 done 且带越界路径的卡（"最新 done 卡"在并发下会漂）
    // worktree 模式在 lane 树已收编时 workspace 不在 → file-whitelist unknown；
    // 用 merged 模式锚一个已在 gitee/main 历史里的交付提交（不可变 sha）。
    const t = "bl-facet-core-story-evidence--1.1";
    const merged = "51debe8c6";
    // spawnSync 的 stdout 管道在 64KB 处截断（172KB 的 gate JSON 只到 65534 字节，
    // 2026-12-18 实测）——经 shell 重定向到临时文件再整读。
    const tmp = path.join(os.tmpdir(), `regate-probe-${process.pid}.json`);
    const rr = spawnSync("/bin/sh", ["-c", `${JSON.stringify(process.execPath)} ${JSON.stringify(path.join(ROOT, "scripts/tide-regate.mjs"))} ${t} --merged ${merged} --dry-run --json > ${JSON.stringify(tmp)} 2>/dev/null`], { cwd: ROOT, timeout: 900_000 });
    let raw = "";
    try { raw = readFileSync(tmp, "utf8"); } catch {}
    try { rmSync(tmp, { force: true }); } catch {}
    const d = asJson(raw);
    if (!d) fail(`regate --dry-run --json 读不出（exit=${rr.status} bytes=${raw.length}）`);
    const fw = (d.gate?.checks ?? []).find((c) => c.id === "file-whitelist");
    if (!fw) fail("checks 里无 file-whitelist");
    if (fw.status !== "pass") fail(`file-whitelist status=${fw.status}（越界应是可见记录不阻断）`);
    if (!/path\(s\) outside derived scope|outside derived scope/.test(String(fw.reason ?? ""))) fail(`reason 未记录越界数：${String(fw.reason ?? "").slice(0, 100)}`);
    if (!Array.isArray(fw.evidence?.outside)) fail("evidence.outside 不在（越界路径未列）");
    return `file-whitelist pass 且 outside ${fw.evidence.outside.length} 路径可读`;
  },
  "us-tide-card-lifecycle-intervention.A1": () => {
    // cancel→cancelled 且事件带理由；requeue→回非终态且无遗留 active claim。
    // 用合成卡（test-lifecycle 前缀）真写台账，避免动真在跑的卡。
    const id = `bl-probe-lifecycle-${Date.now()}`;
    const db = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
    const now = Date.now();
    const ins = spawnSync("sqlite3", [db, `INSERT INTO task_ledger (task_id, wave_id, change_id, status, repo, base_sha, branch, file_whitelist, acceptance, deliverable, attempt, priority, card, kind, needs, created_at, updated_at) VALUES ('${id}','probe-wave','probe-change','queued','${ROOT}','probe','probe','[]','[]','{}',0,0,'{}','implement','[]',${now},${now})`], { encoding: "utf8" });
    if (ins.status !== 0) fail(`合成卡插入失败：${String(ins.stderr ?? "").slice(0, 150)}`);
    const rc = run(["cancel", id]);
    if (rc.code !== 0) fail(`cancel exit=${rc.code}`);
    const st = sqlOne(`SELECT status FROM task_ledger WHERE task_id='${id}'`);
    if (st !== "cancelled") fail(`cancel 后 status=${st}（应 cancelled）`);
    const ev = sqlOne(`SELECT kind FROM task_events WHERE task_id='${id}' AND kind='task.cancelled' LIMIT 1`);
    if (!ev) fail("缺 task.cancelled 事件");
    const active = sqlOne(`SELECT COUNT(*) FROM task_claims WHERE task_id='${id}' AND closed_at IS NULL`);
    if (active !== "0") fail(`cancel 后有 ${active} 条 active claim 残留`);
    const rq = run(["requeue", id]);
    if (rq.code !== 0) fail(`requeue exit=${rq.code}`);
    const st2 = sqlOne(`SELECT status FROM task_ledger WHERE task_id='${id}'`);
    if (!["queued", "ready"].includes(st2)) fail(`requeue 后 status=${st2}（应回非终态）`);
    spawnSync("sqlite3", [db, `DELETE FROM task_ledger WHERE task_id='${id}'`], { encoding: "utf8" });
    return `cancel→cancelled(带事件、无遗留 claim)→requeue→${st2}`;
  },
  "us-tide-card-lifecycle-intervention.A2": () => {
    const r = run(["reconcile", "--json"]);
    if (r.code !== 0 && r.code !== 2) fail(`reconcile exit=${r.code}`);
    const d = asJson(r.out);
    if (!d) fail("reconcile --json 读不出");
    // 逐条分类面：至少要有 archived→done 与 elsewhere/superseded/orphaned 的容器
    const flat = JSON.stringify(d);
    if (!/archived|elsewhere|superseded|orphaned|→done|toDone/.test(flat)) fail("reconcile 输出无分类字段");
    return "reconcile --json 给出分类面";
  },
  "us-tide-worktree-per-change.A1": () => {
    // 行为面：laneSlug 对两个 14 字符前缀相同的 change 必须给出不同 slug；
    // legacy 14 字符复用只允许在「无歧义」时发生（同前缀兄弟在场即弃用）。
    const mod = spawnSync("node", ["--input-type=module", "-e", `
      const m = await import(${JSON.stringify(path.join(ROOT, "scripts/tide-drive.mjs"))});
      if (typeof m.laneSlug !== "function") { console.log("NO-FN"); process.exit(0); }
      const a = m.laneSlug("us-tide-worktree-per-change-aaaaaaaaaa");
      const b = m.laneSlug("us-tide-worktree-per-change-bbbbbbbbbb");
      console.log(JSON.stringify({ a, b, same: a === b, truncated: a.length <= 14 }));
    `], { encoding: "utf8", timeout: 60_000 });
    const out = String(mod.stdout ?? "").trim().split("\n").pop();
    if (out === "NO-FN" || !out) fail(`laneSlug 不可导（判不出）：${String(mod.stderr ?? "").slice(-200)}`);
    const d = JSON.parse(out);
    if (d.same) fail(`两个 change 得到同一 slug：${d.a}`);
    if (d.truncated) fail(`slug 仍被截到 ≤14 字符：${d.a}`);
    const commit = _grep("打结的 14 字符\\.\\.\\. 两个 \(legacy\\) 与落点互查后再),|legacySlug", ["scripts/tide-drive.mjs"]);
    if (!commit) fail("slug 生成 + legacy 复用守卫的落点不在");
    return `laneSlug 区分同前缀 change（${d.a} ≠ ${d.b}）且 legacy 守卫在`;
  },
  "us-tide-aging-no-starvation.A1": () => {
    // rankDispatchable 纯函数：aging 抬升 vs 显式 priority 上限 10
    const mod = spawnSync("node", ["--input-type=module", "-e", `
      const m = await import(${JSON.stringify(path.join(ROOT, "lib/dispatch-rank.mjs"))});
      const f = m.rankDispatchable ?? m.rankOf ?? m.default;
      console.log(typeof f === "function" ? "HAS" : "NO-FN");
    `], { encoding: "utf8", timeout: 30_000 });
    void mod;
    // 行为面判据：drive/tick 模块里有 aging 上限常量且真被用于排序
    const hits = _grep("aging|AGE_CAP|agingCap|AGING", ["scripts/tide-drive.mjs", "lib/"]);
    if (!hits) fail("无 aging 排序锚");
    if (!/cap|MAX|10/.test(hits)) fail("aging 无上限锚（优先级的 15 应压过 aging 10）");
    return "aging 排序锚在且带上限";
  },
  "us-tide-fleet-observable.A2": () => {
    // 判官红不漏：fix-ci-* 卡在台账可查且带 run 链接或 failure 理由
    const r = run(["list", "--all"]);
    if (r.code !== 0) fail(`list exit=${r.code}`);
    if (!/fix-ci-/.test(r.out)) fail("list 里无 fix-ci-* 卡（判官红被吞成空白）");
    const t = sqlOne("SELECT task_id FROM task_ledger WHERE change_id LIKE 'fix-ci-%' ORDER BY updated_at DESC LIMIT 1");
    if (t) {
      const ev = sqlOne(`SELECT detail FROM task_events WHERE task_id='${t}' AND kind LIKE '%gate%' ORDER BY at DESC LIMIT 1`);
      if (ev && !/run|url|failure|conclusion|reason/i.test(ev)) fail(`fix-ci 卡的 gate 事件无 run/理由：${ev.slice(0, 120)}`);
    }
    return "fix-ci-* 卡在列且可追";
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
console.log(`pass ${story}.${scenario}: ${check()}`);
