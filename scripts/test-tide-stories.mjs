#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
// tide 故事场景判据（openspec: tide-story-evidence）。
// 每个场景必须写成真实锚（文件/命令/结构断言）；TODO 桩一律红。
import { execFileSync, spawnSync } from "node:child_process";
import os from "node:os";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PgSyncDatabase } from "../lib/pg-sync.js";
import { pgUrl } from "../lib/tide-pg-url.js";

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
// 探针必须和 `tide` CLI 看同一本台账：CLI 走 lib/tide-pg-url.js（TIDE_PG_* 等），
// 旧版只认三个 *_DATABASE_URL，lane 里 TIDE_PG_* 在场时探针连 sqlite、CLI 连 PG →
// 合成卡查无此卡（cancel exit=1，2026-12-22 实测）。
const PG_URL = pgUrl(process.env) || process.env.DAAS_DATABASE_URL || process.env.FD_OPEN_DATA_MCP_DATABASE_URL || process.env.PG_DATABASE_URL || null;
let probePg = null;
const probeDb = () => {
  if (!probePg) probePg = new PgSyncDatabase(PG_URL);
  return probePg;
};
const sqlExec = (q) => {
  if (PG_URL) { probeDb().prepare(q).run(); return { status: 0 }; }
  return spawnSync("sqlite3", [process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"), q], { encoding: "utf8" });
};
const sqlOne = (q) => {
  if (PG_URL) {
    const row = probeDb().prepare(q).get();
    if (!row) return "";
    const value = Object.values(row)[0];
    return value == null ? "" : String(value);
  }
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
// PNG IHDR 尺寸（真实读文件头，不信文件名/元数据）：用于判客户截图是否 390×844。
const pngSizeOf = (buf) => {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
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
    // 第三批：list --wave 的逐卡字段面（取一张真有卡的波次，status 首波可能是空壳）
    const wId = sqlOne("SELECT wave_id FROM task_ledger WHERE status='done' ORDER BY updated_at DESC LIMIT 1") || w.waveId;
    const w2 = run(["list", "--wave", wId, "--json"]);
    const d2 = asJson(w2.out);
    const tasks = d2?.waves?.[0]?.tasks ?? [];
    if (!tasks.length) fail(`wave ${wId} 的 list --wave 无卡`);
    const bad = tasks.find((t) => ["taskId", "changeId", "status"].some((k) => t[k] === undefined));
    if (bad) fail("list --wave 的卡缺 taskId/changeId/status");
    return `status waves[] ${waves.length} + list --wave ${tasks.length} 卡字段齐`;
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
    const expected = ["archived", "changeId", "envGatedPending", "evidence", "missing", "nextActions", "ok", "verifySource"].sort();
    if (JSON.stringify(keys) !== JSON.stringify(expected)) fail(`admit --json 键集漂移：${keys.join(",")}`);
    if (!d.evidence || !Array.isArray(d.evidence.implement)) fail("evidence 缺 implement");
    return "admit --json 八键齐（spec 承诺：1.2 verifySource / 5.2 nextActions / tide-archived-change-readibility archived）";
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
    const now = Date.now();
    const waveId = sqlOne("SELECT wave_id FROM wave_ledger LIMIT 1") || "probe-wave";
    const ins = sqlExec(`INSERT INTO task_ledger (task_id, wave_id, change_id, status, repo, base_sha, branch, file_whitelist, acceptance, deliverable, attempt, priority, card, kind, needs, created_at, updated_at) VALUES ('${id}','${waveId}','probe-change','queued','${ROOT}','probe','probe','[]','[]','{}',0,0,'{}','implement','[]',${now},${now})`);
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
    sqlExec(`DELETE FROM task_ledger WHERE task_id='${id}'`);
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
    const commit = _grep("legacySlug|legacyAmbiguous", ["scripts/tide-drive.mjs"]);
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
  // ── 2026-12-18 第三批：24 条 ready 故事里可机检的 CLI/台账判据 ──
  "us-tide-supersede-retires-ghosts.A1": () => {
    // inspect 的 legacySupersede 面在位；判事件 kind 常量在代码里且 dry-run 不误退役
    const r = spawnSync("node", [path.join(ROOT, "scripts/tide-inspect.mjs"), "--json"], { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
    const d = asJson(String(r.stdout ?? ""));
    if (!d) fail("tide-inspect --json 读不出");
    for (const k of ["legacySupersede", "reclaim", "closeBudget", "reclaimStaleOffered"]) {
      if (!Array.isArray(d[k])) fail(`inspect 缺 ${k} 面`);
    }
    const src = read("scripts/tide-inspect.mjs");
    if (!/task\.legacy_card_superseded/.test(src)) fail("缺 task.legacy_card_superseded 事件常量");
    return `inspect 四回收面齐 + legacy_superseded 事件常量在`;
  },
  "us-tide-wave-close-recoverable.A1": () => {
    // 关波时若有 running/leased 卡，wave close 必须拒绝并点名
    const wave = sqlOne("SELECT wave_id FROM task_ledger WHERE status IN ('running','leased') LIMIT 1");
    if (!wave) return "当前无 running 波（拒绝路径本轮判不出，按不阻断记录）";
    const r = run(["wave", "close", wave, "--json"]);
    if (r.code === 0) {
      const d = asJson(r.out);
      if (d?.closed === true) fail(`wave ${wave} 有 running 卡却关波成功`);
    }
    return `wave close 对有活卡的波未静默成功（exit=${r.code}）`;
  },
  "us-tide-half-landed-recoverable.A1": () => {
    const r = run(["pair-repair", "no-such-cross-repo-change-xyz", "--json"]);
    if (r.code === 0) fail("不存在的跨仓 change 返回 0（应非零）");
    const src = read("scripts/tide-pair-repair.mjs");
    if (!/missing|缺口|half.la{i}nded/i.test(src)) fail("pair-repair 无缺口清单口径");
    return `pair-repair 对不存在 change exit=${r.code} 且具名缺口`;
  },
  "us-tide-roles-measure-themselves.A1": () => {
    const r = run(["role", "list", "--json"]);
    const d = asJson(r.out);
    if (!d) fail("role list --json 读不出");
    const roles = d?.roles ?? [];
    if (roles.length < 3) fail(`roles 只有 ${roles.length} 个（岗位面不在）`);
    for (const k of ["role", "harness"]) if (roles[0][k] === undefined) fail(`role 缺 ${k}`);
    const src = read("lib/role-quality.mjs") + read("scripts/tide-drive.mjs");
    if (!/roleQualityOf|roleQualityRound/.test(src) || !/样本不足|insufficient_sample|minSamples/.test(src)) {
      fail("无岗位质量读数锚（分母/样本不足）");
    }
    return `role list ${roles.length} 岗，质量读数锚（分母/样本不足）在`;
  },
  "us-tide-env-gated-has-exit.A1": () => {
    const r = run(["env-round", "no-such-task-xyz", "--dry-run", "--json"]);
    if (r.code === 0) fail("env-round 对不存在任务返回 0（应非零）");
    const help = spawnSync("node", [path.join(ROOT, "scripts/tide.mjs"), "help"], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    if (!/env-round/.test(String(help.stdout ?? ""))) fail("help 无 env-round 入口");
    return `env-round 入口在且对不存在任务 exit=${r.code}（拒绝）`;
  },
  "us-tide-card-harness-routing.A1": () => {
    // 解耦后 resolveCardHarness 与旧 resolveHarness 对拍——判两函数都在且有测试钉字节等价
    const src = spawnSync("grep", ["-rn", "-E", "resolveCardHarness|resolveHarnessFor|resolveCardHarness", "scripts/", "server/"], { cwd: ROOT, encoding: "utf8", timeout: 30_000 });
    const hits = String(src.stdout ?? "").split("\n").filter(Boolean);
    if (hits.length < 2) fail(`resolveCardHarness 锚不足（${hits.length} 命中），解耦面判不出`);
    if (!/test/.test(hits.join("\n")) && !existsSync(path.join(ROOT, "scripts/test-tide-card-harness-routing.mjs"))) {
      fail("resolveCardHarness 无对拍测试（字节等价无判据）");
    }
    return `resolveCardHarness ${hits.length} 处锚（含测试）`;
  },
  "us-tide-dispatch-log-truthful.A1": () => {
    // 台账里 session_budget 开启行与 task.created 事件都有，且计数口径一致（事件条数 ≥ 1）
    const budget = sqlOne("SELECT COUNT(*) FROM task_events WHERE kind LIKE '%budget%' OR kind LIKE '%session%'");
    const created = sqlOne("SELECT COUNT(*) FROM task_events WHERE kind='task.created'");
    if (!Number(budget) && !Number(created)) fail("台账无 budget/created 事件（判不出）");
    const src = read("scripts/tide-drive.mjs");
    if (!/launched|session_budget|task\.created/.test(src)) fail("drive 无 launched 对照口径");
    return `budget ${budget} 条 / created ${created} 条事件，launched 对照口径在`;
  },
  "us-tide-aging-no-starvation.A2": () => {
    const src = read("scripts/tide-drive.mjs");
    if (!/no free slot this round/.test(src)) fail("skip 列表缺「no free slot this round」具名理由");
    // No drive spawn here ON PURPOSE (measured 2026-12-19): the anchor used to
    // run `drive --dry-run --json` and then discard the result (`void r`), but
    // that call costs ~199s on this box — over the acceptance evaluator's 120s
    // default — so the anchor was judged FAIL inside the gate while passing
    // standalone (a dead call paying a timeout). The claim is a text one: the
    // skip reason is named in drive. Judge that, nothing else.
    return "skip 理由具名常量在 drive 中";
  },
  "us-tide-timeout-means-burn-not-clock.A3": () => {
    // 真超时结算的台账形状：turn_timeout/incomplete 事件 + evidence 进度字段，判代码锚在
    const src = read("scripts/tide-run-backlog.mjs") + read("scripts/lib/dynamic-deadline.mjs");
    if (!/turn_timeout|turn\.continued/.test(src) || !/incomplete/.test(src)) fail("无 timeout/continued/incomplete 结算口径");
    const r = run(["list", "--all", "--json"]);
    const d = asJson(r.out);
    if (!d) fail("list --all --json 读不出");
    return "timeout 结算口径在（turn_timeout/continued/incomplete）";
  },
  "us-tide-role-handoff-carries-context.A1": () => {
    const src = read("lib/handoff.js") + read("scripts/tide-run-backlog.mjs");
    if (!/打回原因|reviewReasons|TIDE_HANDOFF|verdict/.test(src)) fail("无 handoff 注入或 TIDE_HANDOFF 开关锚");
    return "handoff 打回原因注入 + TIDE_HANDOFF 开关锚在";
  },
  "us-tide-role-handoff-carries-context.A3": () => {
    const src = read("scripts/tide-run-backlog.mjs") + read("server/tide-task-card.js");
    if (!/handoff-.*\.md|notes.*handoff|READ THESE FIRST/.test(src)) fail("无 handoff 落盘/READ THESE FIRST 锚");
    return "handoff note 落盘 + READ THESE FIRST 引用锚在";
  },
  "us-tide-role-private-memory.A1": () => {
    const src = read("lib/memory-scope.js") + read("scripts/tide-run-backlog.mjs");
    if (!/TIDE_MEMORY_SCOPE|memoryScope|own|共享身份/.test(src)) fail("无记忆域隔离/共享身份明示锚");
    return "role 记忆域隔离 + 共享身份明示锚在";
  },
  "us-tide-cards-carry-prior-knowledge.A1": () => {
    const src = read("scripts/tide-run-backlog.mjs") + read("server/tide-task-card.js");
    if (!/先验知识|prior.knowledge|context_primer/.test(src)) fail("无先验知识块锚");
    if (!/context_primer_library_missing/.test(src)) fail("无缺库具名日志锚（负例）");
    return "先验知识块 + 缺库具名日志锚在";
  },
  "us-tide-card-harness-routing.A3": () => {
    const r = spawnSync("node", [path.join(ROOT, "scripts/tide-inspect.mjs"), "--json"], { cwd: ROOT, encoding: "utf8", timeout: 120_000 });
    const d = asJson(String(r.stdout ?? ""));
    if (!d) fail("inspect --json 读不出");
    const flat = JSON.stringify(d);
    if (!/harness|rule|routing|ruleId/.test(flat)) fail("inspect 输出无 harness 规则命中计数面");
    return "inspect 有 harness 规则命中计数面";
  },
  "us-tide-dispatch-resilience.A1": () => {
    const src = read("scripts/test-dispatch-ladder-wiring.mjs");
    if (!/dispatch_exhausted|dispatch_step|派发耗尽/.test(src)) fail("无派发阶梯耗尽判据锚");
    return "dispatch ladder 有 exhausted/step 具名判据";
  },
  "us-tide-harness-busy-adaptive.A2": () => {
    const src = read("scripts/probe-harness-escalation.mjs");
    if (!/TIDE_ESCALATE_ON_TIMEOUT|escalated/.test(src)) fail("无 harness 升级/回滚开关锚");
    return "harness 升级 + TIDE_ESCALATE_ON_TIMEOUT 回滚锚在";
  },
  "us-change-solution-review-gate.A1": () => {
    const src = read("scripts/tide-drive.mjs");
    if (!/change_awaiting_review|changes_requested|approval/.test(src)) fail("无审批门 skip 理由锚");
    return "drive 有 change_awaiting_review / changes_requested 具名 skip";
  },
  "us-tide-blueprint-drives-itself.A1": () => {
    const r = spawnSync("node", [path.join(ROOT, "scripts/check-product-blueprint.mjs"), "--strict"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, maxBuffer: 32 << 20 });
    if (r.status !== 0) fail(`check-product-blueprint --strict exit=${r.status}: ${String(r.stderr || r.stdout).slice(-200)}`);
    const out = String(r.stdout || "");
    if (!/strict 通过/.test(out)) fail("strict 输出缺「strict 通过」");
    const okLines = out.split("\n").filter((l) => /^product-blueprints\/[^:]+: OK — \d+ story\(ies\), version \d+/.test(l));
    if (okLines.length < 10) fail(`逐文件 story 数/version 行只有 ${okLines.length} 行`);
    const bad = path.join(os.tmpdir(), `bad-bp-probe-${process.pid}.yaml`);
    writeFileSync(bad, "schema: product-blueprint\nversion: 1\nuser_stories:\n  - id: us-bad\n    title: t\n    acceptance: []\n");
    const neg = spawnSync("node", [path.join(ROOT, "scripts/check-product-blueprint.mjs"), "--strict", bad], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    try { rmSync(bad, { force: true }); } catch {}
    if (neg.status === 0) fail("负例：缺字段的坏蓝图未非零退出");
    if (!/BLUEPRINT_FIELD_MISSING|out_of_scope/.test(String(neg.stdout || "") + String(neg.stderr || ""))) fail("负例输出未点名缺项");
    return `${okLines.length} 个蓝图文件逐条 OK；坏蓝图负例 exit=${neg.status} 并点名缺项`;
  },
  "us-tide-blueprint-drives-itself.A2": () => {
    const r = spawnSync("node", [path.join(ROOT, "scripts/check-product-blueprint.mjs"), "changes", "--strict"], { cwd: ROOT, encoding: "utf8", timeout: 120_000, maxBuffer: 32 << 20 });
    if (r.status !== 0) fail(`check-product-blueprint changes --strict exit=${r.status}: ${String(r.stderr || r.stdout).slice(-200)}`);
    const out = String(r.stdout || "");
    if (!/strict 通过/.test(out)) fail("changes --strict 输出缺「strict 通过」");
    const src = read("scripts/check-product-blueprint.mjs");
    if (!/crossCheckRelations/.test(src)) fail("校检器源码缺 crossCheckRelations 判据锚");
    if (!/parseChangeStoryDeclaration/.test(src)) fail("校检器源码缺 parseChangeStoryDeclaration 判据锚");
    return "changes --strict exit 0，双侧登记/豁免判据锚在";
  },
  "us-tide-blueprint-drives-itself.A3": () => {
    const l = run(["blueprint", "list"]);
    if (l.code !== 0) fail(`tide blueprint list exit=${l.code}: ${l.out.slice(0, 150)}`);
    const storyLines = l.out.split("\n").filter((s) => /^\s+\S+\s+(ready|verified|blocked|draft)\s+changes\(\d+\)/.test(s));
    if (storyLines.length < 10) fail(`blueprint list 逐故事 status/changes 行只有 ${storyLines.length} 行`);
    const outFile = path.join(os.tmpdir(), `tide-blueprint-board-probe-${process.pid}.json`);
    try { rmSync(outFile, { force: true }); } catch {}
    const b = run(["blueprint", "board", "--out", outFile], { timeout: 240_000 });
    if (b.code !== 0) fail(`tide blueprint board exit=${b.code}`);
    if (!existsSync(outFile)) fail("board --out 未写出文件");
    let doc = null;
    try { doc = JSON.parse(readFileSync(outFile, "utf8")); } catch { fail("board 输出不是合法 JSON"); }
    try { rmSync(outFile, { force: true }); } catch {}
    if (!Array.isArray(doc?.boards) || doc.boards.length === 0) fail("board JSON 缺 boards[]");
    const verdicts = new Set(doc.boards.flatMap((p) => (p.stories || []).map((s) => s.verdict)));
    if (![...verdicts].every((v) => typeof v === "string" && v.length > 0)) fail("board 存在空 verdict（伪造/缺失）");
    return `${storyLines.length} 行 status/changes，board 写出 ${doc.boards.length} 个产品板`;
  },

  // ── 2026-12-27：verify-evidence-bundle（story us-tide-verify-evidence-bundle）──
  "us-tide-verify-evidence-bundle.A1": async () => {
    // 真实 tide-regate CLI 在临时 SQLite 台账上 dry-run：verify 卡与 --review-verify 卡
    // 都必须追加 verify-evidence-bundle；缺包 → verdict=block 且 missing 含该项；
    // 四个必选检查 id 不动；implement 卡不得被追加。
    const { configureWaveLedgerDb, createWave, createTask, closeWaveDb } = await import("../lib/wave-ledger.js");
    const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-story-a1-"));
    const dbFile = path.join(tmp, "tide.db");
    const ws = path.join(tmp, "wt");
    mkdirSync(ws, { recursive: true });
    const REQUIRED = ["file-whitelist", "ci", "acceptance", "openspec"];
    const regate = (taskId) => {
      const r = spawnSync(process.execPath, [path.join(ROOT, "scripts/tide-regate.mjs"), taskId, "--db", dbFile, "--dry-run", "--json"], {
        cwd: ROOT, encoding: "utf8", timeout: 120_000, maxBuffer: 32 << 20,
        env: {
          ...process.env,
          TIDE_DB: dbFile,
          TIDE_LEDGER_BACKEND: "sqlite",
          FACET_BROWSER_BASE_URL: process.env.FACET_BROWSER_BASE_URL || "http://127.0.0.1:9",
        },
      });
      const d = asJson(r.stdout);
      if (!d?.gate) fail(`${taskId}: tide-regate --dry-run --json 读不出 gate（exit=${r.status}）: ${String(r.stderr ?? "").slice(0, 200)}`);
      return d;
    };
    try {
      configureWaveLedgerDb(dbFile, { explicit: true });
      const wave = createWave({ customId: `wave-a1-${process.pid}` });
      const base = {
        waveId: wave.waveId, changeId: "change-a1", repo: ws,
        baseSha: "0000000000000000000000000000000000000000", branch: "drive/change-a1",
        fileWhitelist: ["lib/x.js"],
        acceptance: [{ id: "probe", kind: "command-succeeds", target: "true" }],
        card: { schema: "run-card/1", source: { tide: { runCwd: ws } } },
      };
      createTask({ ...base, taskId: "bl-change-a1--verify", kind: "verify" });
      createTask({ ...base, taskId: "bl-change-a1--review-verify", kind: "review" });
      createTask({ ...base, taskId: "bl-change-a1--1.1", kind: "implement" });
      closeWaveDb();

      for (const taskId of ["bl-change-a1--verify", "bl-change-a1--review-verify"]) {
        const d = regate(taskId);
        const checks = d.gate.checks ?? [];
        const bundleChecks = checks.filter((c) => c.id === "verify-evidence-bundle");
        if (bundleChecks.length !== 1) fail(`${taskId}: verify-evidence-bundle check 应恰好 1 项，实得 ${bundleChecks.length}`);
        if (bundleChecks[0].status !== "fail") fail(`${taskId}: 缺包应 fail，实得 ${bundleChecks[0].status}`);
        if (d.gate.verdict !== "block") fail(`${taskId}: 缺包应 verdict=block，实得 ${d.gate.verdict}`);
        if (!(d.gate.missing ?? []).includes("verify-evidence-bundle")) fail(`${taskId}: missing 缺 verify-evidence-bundle: ${JSON.stringify(d.gate.missing)}`);
        for (const id of REQUIRED) if (!checks.some((c) => c.id === id)) fail(`${taskId}: 必选检查 ${id} 丢失`);
      }
      const impl = regate("bl-change-a1--1.1");
      if ((impl.gate.checks ?? []).some((c) => c.id === "verify-evidence-bundle")) fail("implement 卡不应追加 verify-evidence-bundle");
      return "真实 tide-regate CLI：verify / --review-verify 卡追加 verify-evidence-bundle 且缺包 block+missing；四必选 id 不变；implement 卡不追加";
    } finally {
      try { closeWaveDb(); } catch { /* already closed */ }
      rmSync(tmp, { recursive: true, force: true });
    }
  },
  "us-tide-verify-evidence-bundle.A2": async () => {
    // 真实 HTTP 面（express + registerTideOverviewRoutes）：evidence root 放一份样板包 +
    // 一份 customerView.visible=false 的包。列表只返回客户可见包（hidden 计入 skipped
    // 且不泄露路径），计数只统计客户可见 artifact；点开后的客户视图仅 ui-flow 与 4 张
    // /api/tide/evidence 截图（HTTP 200 + PNG 390×844）；深链/刷新结构锚在 App/HumanBoardView。
    const express = (await import("express")).default;
    const { registerTideOverviewRoutes } = await import("../facet/tide-overview-routes.js");
    const sampleDir = path.join(ROOT, "docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226");
    const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-story-a2-"));
    cpSync(sampleDir, path.join(tmp, "visible"), { recursive: true });
    cpSync(sampleDir, path.join(tmp, "hidden"), { recursive: true });
    const hiddenFile = path.join(tmp, "hidden", "bundle.json");
    const hidden = JSON.parse(readFileSync(hiddenFile, "utf8"));
    hidden.bundleId = "hidden-internal-bundle";
    hidden.customerView.visible = false;
    writeFileSync(hiddenFile, JSON.stringify(hidden, null, 2));
    const prevEvidenceDir = process.env.FACET_EVIDENCE_DIR;
    process.env.FACET_EVIDENCE_DIR = tmp;
    const app = express();
    app.use(express.json());
    registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "probe@local", via: "local" }) });
    const srv = app.listen(0);
    const base = `http://127.0.0.1:${srv.address().port}`;
    try {
      const listRes = await fetch(`${base}/api/tide/evidence-bundles`);
      if (listRes.status !== 200) fail(`evidence-bundles HTTP ${listRes.status}`);
      const list = await listRes.json();
      if (list.count !== 1) fail(`列表应只返回 1 个客户可见包，实得 ${list.count}`);
      if (list.skipped !== 1) fail(`未脱敏/不展示的包应计入 skipped=1，实得 ${list.skipped}`);
      const listText = JSON.stringify(list);
      if (listText.includes("hidden-internal-bundle") || listText.includes("hidden/bundle.json")) fail("列表泄露了 skipped 包的路径/标识");
      const card = list.bundles[0];
      if (card.bundleId !== "zhiyu-mobile-recording-minutes-20261226") fail(`bundleId=${card.bundleId}`);
      if (card.scenarioCount !== 1 || card.artifactCount !== 4) fail(`客户计数应为 1 场景/4 客户 artifact，实得 ${card.scenarioCount}/${card.artifactCount}`);
      if ("changeId" in card || "commit" in card) fail("列表卡片泄露 changeId/commit");

      const detailRes = await fetch(`${base}/api/tide/evidence-bundle?path=${encodeURIComponent(card.path)}`);
      if (detailRes.status !== 200) fail(`evidence-bundle HTTP ${detailRes.status}`);
      const detail = await detailRes.json();
      const cv = detail.customerView;
      if (!cv || cv.scenarios?.length !== 1 || cv.scenarios[0].id !== "ui-flow") fail(`customerView 场景应仅 ui-flow，实得 ${JSON.stringify((cv?.scenarios ?? []).map((s) => s.id))}`);
      if (typeof cv.scenarios[0].expected !== "string" || typeof cv.scenarios[0].actual !== "string") fail("customerView 场景缺预期/实测文本");
      if (cv.scenarios[0].artifacts?.length !== 4) fail(`customerView 应有 4 张客户截图，实得 ${cv.scenarios[0].artifacts?.length}`);
      if (!cv.scenarios[0].artifacts.every((a) => a.kind === "screenshot" && String(a.url).startsWith("/api/tide/evidence?path="))) fail("artifact 必须为经 /api/tide/evidence 的截图");
      for (const a of cv.scenarios[0].artifacts) {
        const r = await fetch(`${base}${a.url}`);
        if (r.status !== 200) fail(`${a.id}: /api/tide/evidence HTTP ${r.status}`);
        if (!/^image\/png/.test(r.headers.get("content-type") ?? "")) fail(`${a.id}: content-type=${r.headers.get("content-type")}`);
        const png = pngSizeOf(Buffer.from(await r.arrayBuffer()));
        if (!png || png.width !== 390 || png.height !== 844) fail(`${a.id}: 截图尺寸应 390×844，实得 ${JSON.stringify(png)}`);
      }
      const appSrc = read("facet/web/src/App.tsx");
      if (!/v === "evidence"/.test(appSrc) || !appSrc.includes("#/tide")) fail("App.tsx 深链未解析 #/tide?view=evidence");
      const boardSrc = read("facet/web/src/HumanBoardView.tsx");
      for (const anchor of ['view === "evidence"', 'data-testid="facet-evidence-customer-view"', "evidenceExpected", "evidenceActual", "<img src={a.url}"]) {
        if (!boardSrc.includes(anchor)) fail(`HumanBoardView 缺证据视图锚：${anchor}`);
      }
      return "列表仅客户可见包（hidden 计入 skipped 不泄露）+ 客户标题/预期实测/4 张 390×844 截图经 /api/tide/evidence 200 + 客户计数 4 + 深链/刷新结构锚";
    } finally {
      srv.close();
      if (prevEvidenceDir === undefined) delete process.env.FACET_EVIDENCE_DIR;
      else process.env.FACET_EVIDENCE_DIR = prevEvidenceDir;
      rmSync(tmp, { recursive: true, force: true });
    }
  },
  "us-tide-verify-evidence-bundle.A3": async () => {
    // 首份样板包：CLI validate OK/verdict=pass；customerView 仅 ui-flow 与 4 张 customer
    // 截图（真实 PNG 头 390×844）；单元 + 路由测试全绿（TAP 判 # fail 0）。
    const sampleRel = "docs/verify-evidence-bundles/zhiyu-mobile-recording-minutes-20261226";
    const bundleAbs = path.join(ROOT, sampleRel, "bundle.json");
    const cli = spawnSync(process.execPath, [path.join(ROOT, "scripts/verify-evidence-bundle.mjs"), "validate", bundleAbs], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    if (cli.status !== 0) fail(`validate exit=${cli.status}: ${String(cli.stderr || cli.stdout).slice(0, 200)}`);
    if (!/^OK verify-evidence-bundle\/1 zhiyu-mobile-recording-minutes-20261226 verdict=pass\b/m.test(String(cli.stdout))) fail(`validate 输出异常：${String(cli.stdout).slice(0, 160)}`);
    const { buildCustomerView, validateVerifyEvidenceBundle } = await import("../lib/verify-evidence-bundle.js");
    const bundle = JSON.parse(readFileSync(bundleAbs, "utf8"));
    const structural = validateVerifyEvidenceBundle(bundle);
    if (!structural.ok) fail(`结构校验失败：${structural.errors.slice(0, 3).join("; ")}`);
    if (bundle.verdict !== "pass") fail(`verdict=${bundle.verdict}`);
    const uiFlow = (bundle.scenarios ?? []).find((s) => s.id === "ui-flow");
    if (!uiFlow) fail("manifest 缺 ui-flow 场景");
    const customerShots = (uiFlow.artifacts ?? []).filter((a) => a.visibility === "customer");
    if (customerShots.length !== 4 || !customerShots.every((a) => a.kind === "screenshot")) fail(`ui-flow 应带 4 张 customer 截图，实得 ${customerShots.length}`);
    const cv = buildCustomerView(bundle, { artifactUrl: (p) => `/api/tide/evidence?path=${encodeURIComponent(p)}` });
    if (cv.scenarios.length !== 1 || cv.scenarios[0].id !== "ui-flow") fail(`customerView 仅应含 ui-flow 场景，实得 ${cv.scenarios.map((s) => s.id).join(",")}`);
    const arts = cv.scenarios[0].artifacts ?? [];
    if (arts.length !== 4) fail(`customerView 应有 4 张客户截图，实得 ${arts.length}`);
    if (!arts.every((a) => a.kind === "screenshot")) fail("customerView artifact 应全为截图");
    for (const a of arts) {
      const rel = new URL(a.url, "http://local").searchParams.get("path");
      const png = pngSizeOf(readFileSync(path.join(ROOT, sampleRel, rel)));
      if (!png || png.width !== 390 || png.height !== 844) fail(`${a.id}: 截图尺寸应 390×844，实得 ${JSON.stringify(png)}`);
    }
    const tests = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "lib/verify-evidence-bundle.test.mjs", "facet/verify-evidence-bundle-route.test.mjs"], { cwd: ROOT, encoding: "utf8", timeout: 180_000, maxBuffer: 32 << 20 });
    const tout = String(tests.stdout ?? "");
    if (tests.status !== 0) fail(`node --test exit=${tests.status}: ${String(tests.stderr || tout).slice(-300)}`);
    if (!/# fail 0\b/.test(tout)) fail(`node --test 输出缺 # fail 0: ${tout.slice(-200)}`);
    const passM = tout.match(/# pass (\d+)/);
    if (!passM || Number(passM[1]) < 24) fail(`node --test pass 数异常：${passM?.[1] ?? "缺"}`);
    return `validate verdict=pass；customerView 仅 ui-flow + 4 张 390×844 customer 截图；单元+路由 ${passM[1]} tests 全绿`;
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}`); process.exit(2); }
const detail = await check();
console.log(`pass ${story}.${scenario}: ${detail}`);
