#!/usr/bin/env node
// ── tide-inspect: periodic inspection of the RUNNING plane (user 12-12) ─────
//
// 用户原话：「这本质是个缺陷，就是没有一个机制定期的巡检现在执行的任务」
// Three times today the pool read "full" while it was empty: a runner died
// between settle and its exit hooks, leaving a `running` card row and an open
// session_budget row that maxLive counted forever. Nothing noticed until the
// operator asked "why are there only 4 lanes". This verb is that noticing.
//
// CHECKS (each one heals with an audit event, never silently):
//   1. orphan-runner: a `running` card older than the grace window whose
//      change has NO live runner process → close claim + session, card → ready,
//      event `task.orphan_reclaimed`.
//   2. budget-leak: an open session_budget row whose task is not running
//      (terminal/settled), or which is a SUPERSEDED older row for a task that
//      has a newer live session → close it, event `task.budget_leak_closed`.
//   3. legacy-card-supersede: a legacy whole-change card (task_id ==
//      `bl-<changeId>`, no `--N` suffix) whose change already has split-card
//      rows (`bl-<changeId>--*`) in the ledger → card → cancelled, event
//      `task.legacy_card_superseded` (payload names the sibling split cards).
//
// USAGE
//   tide inspect [--apply] [--json] [--grace-ms N] [--db path]
//   tide inspect --reclaim-only [--apply] [--json]   # 只跑回收：重启后第一拍用
// Exit: 0 = clean or healed; 1 = issues found in report-only mode, or a heal
//       that could not be written (see `failed` / `healFailed` in the output);
//       2 = usage.
//
// ORDERING (this is the whole point of --reclaim-only): lanes are reclaimed
// BEFORE the merge/admit scan, never behind it. Reclaim judges "running card +
// no live runner for its change", which has nothing to do with whether a merge
// card can be admitted. Measured 2026-12-19 08:16: `inspect --apply` ran ~60
// merge admits (20-40s each) first, so 30 minutes after ignition it had still
// printed zero reclaims; a human `cancel`+`requeue` of 12 cards did the job.
// A restart must be able to give slots and budgets back in ONE call.

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import os from "node:os";
import path from "node:path";
import { completeTask, configureWaveLedgerDb, requeueTask, sessionBudgetLimits } from "../lib/wave-ledger.js";
import { isPgBackend, syncSqlLines, syncSqlExec } from "../lib/tide-sync-db.js";
import { loadPolicy } from "../lib/dispatch-policy.js";
import { loadTaskPlanFile, planCardSpecs } from "../server/tide-task-plan.js";
import { ESCALATE_VIA } from "../lib/no-deliverable-escalation.js";
import { environmentFailureReason } from "./lib/harness-health.mjs";

// Story decl coverage imports (for the periodic scan of undeclared scenarios / drift)
import { checkScenarioCoverage, checkNarrativeDrift, readAcceptanceDecl } from "./lib/story-evidence-decl.js";
import { parseChangeStoryDeclaration } from "../lib/blueprint-rules.js";
import { loadBlueprints } from "./check-product-blueprint.mjs";

const DB = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");
const argv = process.argv.slice(2);
const apply = argv.includes("--apply");
const asJson = argv.includes("--json");
// Fast path: reclaim + budget-leak only. Never touches the merge/admit scan.
const reclaimOnly = argv.includes("--reclaim-only");
const graceArg = argv.find((a) => a.startsWith("--grace-ms="));
const gi = argv.indexOf("--grace-ms");
const graceMs = Number(graceArg ? graceArg.split("=")[1] : gi >= 0 ? argv[gi + 1] : "") || 120_000;

function sql(query) {
  // PG 优先（2026-12-19 直连面迁移）：PG 是台账后端时直连查询也走 PG。
  if (isPgBackend()) return syncSqlLines(query);
  const out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, query], { encoding: "utf8", maxBuffer: 16 << 20 }).trim();
  return out ? out.split("\n") : [];
}
/** 写语句（单条或多条 `;` 分隔）：PG 优先；SQLite 走 sqlite3 CLI。 */
function sqlExec(query) {
  if (isPgBackend()) { syncSqlExec(query); return; }
  execFileSync("sqlite3", ["-cmd", ".timeout 5000", DB, query], { encoding: "utf8", maxBuffer: 16 << 20, stdio: ["ignore", "pipe", "pipe"] });
}
// ── 判活：change 有没有活 runner（这条模式就是「runner 活着的卡不动」的判据）──
// 2026-12-22 修：旧模式 `--changes ${id}( |$)` 只认**单卡**形态，而
// `tide-drive` 自 2026-12-16 起按批派 lane —— argv 是 `--changes a,b,c`
// （scripts/tide-drive.mjs::batchLaneArgs，runner 已支持逗号批）。批 lane 里
// 正在跑的 change 于是被判成「无 runner」：inspect 会把活卡当 orphan 回收回
// ready、顺手关掉它的 session_budget，同时下一拍 runner 还在跑同一张卡。
// 判据 scripts/test-tide-inspect.mjs「判活模式」用真实 argv 形态钉住：
// 单卡 + 批 lane（首/中/末位）都命中，子串（`ab` vs `abx`）不误命。
// 与 scripts/tide-drive.mjs::laneAlivePattern 同口径（token 边界，不子串）；
// change id 里的正则元字符转义——id 带 `.` 时旧模式还会误命中别的 change。
export function runnerAlivePattern(changeId) {
  const esc = String(changeId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return `tide-run-backlog\\.mjs --changes ([^ ]*,)?${esc}(,| |$)`;
}

/**
 * change 是否有活 runner。空 changeId = 判不了 → true（宁可不治，不可错治：
 * 误回收一张活卡比漏回收一张死卡贵得多）。
 * `pgrep` 可注入（收模式字符串，返回布尔），让判据能断言「真去比对的模式长什么样」。
 */
export function runnerAlive(changeId, { pgrep = null } = {}) {
  if (!changeId) return true; // cannot judge → do not heal
  const pattern = runnerAlivePattern(changeId);
  if (typeof pgrep === "function") return pgrep(pattern);
  try {
    execFileSync("pgrep", ["-f", pattern], { stdio: "ignore" });
    return true;
  } catch { return false; }
}
const runnerAliveFor = (changeId) => runnerAlive(changeId);

// Node liveness by LEASE, not Ready (12-13: three "Ready lies" in one day —
// two edge nodes and a control-plane shard, up to 25h stale. condition.lastHeartbeatTime
// only moves on STATE CHANGE, so it says nothing about freshness; the kube-node-lease
// renewTime is the real heartbeat: leaseDuration 40s, renewed every ~10s).
// Verdict: renewTime older than maxAgeMs ⇒ the node's kubelet is dead even if
// Ready reads True. Report-only (healing a node is an ops action, not inspect's).
export function staleNodeLeases({ now = Date.now(), maxAgeMs = 40_000, getLeases = null } = {}) {
  const run = getLeases ?? (() => {
    const out = execFileSync("kubectl", ["get", "leases", "-n", "kube-node-lease", "-o", "json"], { encoding: "utf8", timeout: 20_000 });
    return JSON.parse(out).items.map((l) => ({ name: l.metadata.name, renewTime: l.spec?.renewTime ?? null }));
  });
  let leases;
  try { leases = run(); } catch { return { ok: null, reason: "lease read failed", stale: [] }; }
  const stale = [];
  for (const l of leases) {
    const t = Date.parse(l.renewTime ?? "");
    if (!Number.isFinite(t)) continue; // cannot judge → not stale
    if (now - t > maxAgeMs) stale.push({ name: l.name, ageMs: now - t });
  }
  return { ok: stale.length === 0, stale };
}

// ── pure planner (testable without a ledger) ────────────────────────────────
export function planInspection({ runningCards = [], budgetRows = [], staleOffered = [], staleEvidence = [], staleMerge = [], stalePass = [], rateLimitedFailed = [], now = Date.now(), graceMs = 120_000, liveSessions = 0, maxLive = Infinity } = {}) {
  const reclaim = [];
  for (const c of runningCards) {
    if (c.runnerAlive) continue;
    if (now - (c.updatedAt ?? 0) < graceMs) continue;
    reclaim.push({ taskId: c.taskId, changeId: c.changeId ?? null, ageMs: now - (c.updatedAt ?? 0) });
  }
  // A budget row is leaked only when it cannot belong to a live turn:
  //   · its task is TERMINAL (done/failed/cancelled/blocked) — the row should
  //     have been closed at settle; OR
  //   · its change has NO live runner process — nobody can be spending it.
  // A row whose runner is alive and whose task is merely offered/ready is a
  // dispatch-gap transient (runner between settle and next claim), not a leak.
  const TERMINAL = new Set(["done", "failed", "cancelled", "blocked"]);
  const closeBudget = [];
  for (const b of budgetRows) {
    const age = now - (b.openedAt ?? 0);
    if (age < graceMs) continue;
    if (!b.taskId) continue; // conductor/host sessions: not ours to judge
    const terminal = TERMINAL.has(b.taskStatus ?? "");
    // A SINGLE dead reading is not death (measured 12-13 07:53: a LIVE lane's
    // session was closed as a "leak" because pgrep missed it at that instant —
    // the card then ran 30 more minutes with no budget row). Leaks are
    // persistent; one sample is not. Require BOTH signals stale:
    //   · no runner process for the change, AND
    //   · the card's own heartbeat (updated_at, refreshed every ~20s while a
    //     turn is pending) frozen past the grace window.
    // A running lane refreshes updated_at continuously, so a live card can
    // never trip this even if one pgrep sample misses.
    const heartbeatStale = now - (b.taskUpdatedAt ?? 0) > graceMs;
    const dead = b.runnerAlive === false && heartbeatStale;
    if (!terminal && !dead) continue;
    closeBudget.push({ sessionId: b.sessionId, taskId: b.taskId, taskStatus: b.taskStatus ?? null, ageMs: age, why: terminal ? "terminal_task" : "no_runner" });
  }
  // tide-stale-offered-reclaim: offered cards stranded on a closed wave.
  // These were not reclaimed by closeWave (pre-fix or race); heal them here.
  const reclaimStaleOffered = staleOffered.map((t) => ({
    taskId: t.taskId, waveId: t.waveId, ageMs: now - (t.createdAt ?? 0),
  }));
  // 越限探测（调度岗 12-12 首轮巡检缺口 6）：两项既有检查只找死会话；
  // live > maxLive 是活会话太多，同样要报。只报不治——杀活会话不是 inspect 的权。
  const overCeiling = liveSessions > maxLive ? { liveSessions, maxLive, over: liveSessions - maxLive } : null;
  return { reclaim, closeBudget, reclaimStaleOffered, staleEvidence, staleMerge, stalePass, rateLimitedFailed, overCeiling };
}

// ── reclaim 落账（PHASE 1，可注入 exec 以便判据用真夹具断言）────────────────
// 两个归还动作合成一次调用：running 卡回 ready + 写 `task.orphan_reclaimed` +
// 关它的 session_budget 行。**这里没有任何 admit 依赖**——判据（
// scripts/test-tide-inspect.mjs「reclaim 快路」）钉的就是这一条：把回收挪到
// admit 扫描之后、或让回收读 admit 结果，该用例立刻红。
// 两处纪律（2026-12-22 补，判据见 scripts/test-tide-inspect.mjs 三条同名用例）：
//
// ① **一张卡只算一次、只写一条事件**。orphan 卡的 reclaim 语句按 `task_id` 关
//    预算行，而同一个 change 无 runner 时 planInspection 也会把那行放进
//    closeBudget（why=no_runner）——同一件事走两条路径。旧版任其双跑：12 张卡
//    报 `healed=24`，还给一条根本不是泄漏的会话写 `task.budget_leak_closed`。
//    08:16 那种重启现场，操作手看到「healed=24」会以为修了 24 件事，而审计里
//    多出的 12 条泄漏事件在事后复盘时指向错误的故障面。凡已被 reclaim 覆盖的
//    任务，其预算行进 `covered`（不重复计数、不写第二条事件）。
//
// ② **写不进去要说话**。旧版 `catch {}` 把落账失败吞掉：台账锁住 / PG 掉线时
//    `--reclaim-only --apply` 照样 exit 0、healed=0，与「本来就干净」无法区分——
//    而这一条正是本卡要消灭的那类静默（点火半小时零 reclaim 而没人发现）。
//    失败逐条进 `failed[]`，由 main 折算成非 0 退出码。
export function healReclaim({ reclaim = [], closeBudget = [], now = Date.now(), exec = sqlExec } = {}) {
  let healed = 0;
  const reclaimed = [];
  const covered = [];
  const closed = [];
  const failed = [];
  const reclaimedTaskIds = new Set();
  // 失败原因要留得住：execFileSync 抛出的 message 是「Command failed: sqlite3 …
  // <整条多语句 SQL>」，真因（"attempt to write a readonly database"）在 stderr
  // 末行。按 message 截 300 字只会留下回显的 SQL，于是报出「失败」却不说为什么——
  // 那就等于把静默换成了哑巴报错。优先取 stderr 末行。
  const errText = (err) => {
    const raw = String(err?.stderr ?? "").trim() || String(err?.message ?? err);
    const last = raw.split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? raw;
    return last.slice(0, 300);
  };
  for (const r of reclaim) {
    try {
      const tid = r.taskId.replace(/'/g, "''");
      const cid = (r.changeId ?? "").replace(/'/g, "''");
      exec(`UPDATE task_claims SET status='closed', closed_at=${now}, close_reason='orphaned_runner' WHERE task_id='${tid}' AND status='active';
           UPDATE session_budget SET closed_at=${now} WHERE task_id='${tid}' AND closed_at IS NULL;
           UPDATE task_ledger SET status='ready', lease_owner=NULL, lease_expires_at=NULL, updated_at=${now} WHERE task_id='${tid}' AND status='running';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.orphan_reclaimed','{"via":"tide inspect","changeId":"${cid}","ageMs":${r.ageMs}}',${now});`);
      healed += 1;
      reclaimed.push(r.taskId);
      reclaimedTaskIds.add(r.taskId);
    } catch (err) {
      // 不留静默：下一拍会重试，但本拍的失败必须让调用方看见。
      failed.push({ kind: "reclaim", id: r.taskId, error: errText(err) });
    }
  }
  for (const b of closeBudget) {
    // ① 已被同一张卡的 reclaim 关掉了：记 covered，不重复计数、不写第二条事件。
    if (b.taskId && reclaimedTaskIds.has(b.taskId)) { covered.push(b.sessionId); continue; }
    try {
      const sid = b.sessionId.replace(/'/g, "''");
      exec(`UPDATE session_budget SET closed_at=${now} WHERE session_id='${sid}' AND closed_at IS NULL;` +
        (b.taskId ? ` INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${b.taskId.replace(/'/g, "''")}','task.budget_leak_closed','{"via":"tide inspect","sessionId":"${sid.replace(/"/g, '\\"')}","ageMs":${b.ageMs}}',${now});` : ""));
      healed += 1;
      closed.push(b.sessionId);
    } catch (err) {
      failed.push({ kind: "budget", id: b.sessionId, error: errText(err) });
    }
  }
  return { healed, reclaimed, covered, closed, failed };
}

// tide-acp-rate-limit-backoff 1.3：failed 卡的 settle 证据命中 429/rate_limit
// 时走 requeue 同路径回 ready，写具名事件 task.requeued_env_429；普通 failed
// 卡不动。证据已由 envKill 分支写入 evidence_ref.error。
export function healRateLimitedFailed(list = [], { now = Date.now(), requeue = requeueTask, exec = sqlExec } = {}) {
  let healed = 0;
  const requeued = [];
  const failed = [];
  for (const x of list) {
    const taskId = x?.taskId;
    if (!taskId) continue;
    try {
      const res = requeue(taskId, { reason: "env_429_self_heal" });
      if (res?.ok === false) {
        failed.push({ kind: "requeue_429", id: taskId, error: String(res.error ?? res.code ?? "requeue failed").slice(0, 300) });
        continue;
      }
      const tid = taskId.replace(/'/g, "''");
      exec(`INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.requeued_env_429','{"via":"tide inspect","reason":"rate_limit_evidence"}',${now})`);
      healed += 1;
      requeued.push(taskId);
    } catch (err) {
      const raw = String(err?.message ?? err).split("\n").pop() ?? String(err);
      failed.push({ kind: "requeue_429", id: taskId, error: raw.slice(0, 300) });
    }
  }
  return { healed, requeued, failed };
}

// ── tide-legacy-card-supersede 1.1: legacy whole-change card retirement ─────
// tasks.yaml 分卡机制之前注册的「整 change 单卡」在 change 获得分卡后永不退役：
// 对每轮 pool 它永远「有活干」（change 永不 idle），guard 1.2 的 needs 过滤对它
// 也不触发（legacy 卡 needs=[]，实测 15 张卡把 change 钉死在 busy）。
// 判据取「台账存在兄弟分卡行」而不是「plan 文件存在」（design D2）：兄弟行在
// 台账出现才是分卡已生效的证据——plan 声明了卡但 first-dispatch 还没跑时，
// supersede 会让 change 在导入期意外失去唯一卡。`--merge` 占位卡不是分卡证据：
// 它是旧整 change 流程自己的卡，把它当兄弟会把唯一 implement 卡误退役。
// 兄弟行全部 done 之后 legacy 卡同样退役——它追的是旧交付形态，不是新事实。
// 终态卡不动：done 是历史，cancel 会伪造审计；running 有活 lane，由
// orphan-runner 链自然回收成 ready 后下一轮再退役。
const LEGACY_PENDING = new Set(["ready", "queued", "offered", "blocked"]);

export function planLegacySupersede({ rows = [], planChanges = null, planIdsOf = null, rawPlanIdsOf = null } = {}) {
  // rows: [{taskId, changeId, status?}] — status 只对 legacy 卡本身有意义
  // （待定状态才退役）；兄弟行任意状态都算证据。
  // planChanges (2026-12-14 second shape): Set of changeIds that HAVE a
  // tasks.yaml. The `--review`/`--verify` placeholder cards on such a change
  // are ghosts too — the plan's own judge rows carry those segments, and the
  // placeholders can never be dispatched (nothing references them), but nothing
  // retired them: 6 such cards sat queued for a day+ (measured: card-flow /
  // fix-ci-ci-20261213 / edge-entry). The whole-change card AND its pair of
  // placeholders retire together; `--merge` stays (it is the closing card).
  const hasPlan = planChanges instanceof Set ? planChanges : null;
  const byChange = new Map();
  for (const r of rows) {
    if (!r.changeId) continue;
    const legacyId = `bl-${r.changeId}`;
    if (!byChange.has(r.changeId)) byChange.set(r.changeId, { legacy: [], placeholders: [], siblingIds: new Set() });
    const g = byChange.get(r.changeId);
    const isPlaceholder = r.taskId === `${legacyId}--review` || r.taskId === `${legacyId}--verify`;
    if (r.taskId === legacyId) g.legacy.push(r);
    else if (isPlaceholder && hasPlan?.has(r.changeId)) g.placeholders.push(r);
    else if (r.taskId.startsWith(`${legacyId}--`) && r.taskId !== `${legacyId}--merge`
      && !isPlaceholder) {
      // Sibling evidence = PLAN-shaped ids (`--1.1`, `--2.1`…) only. The
      // legacy flow's OWN `--review`/`--verify` placeholders are not evidence
      // that split cards took over — counting them retired the real implement
      // card of every legacy change (dry-run 2026-12-14 caught all five
      // ignition-launched changes about to lose their only work card).
      g.siblingIds.add(r.taskId);
    }
  }
  const out = [];
  const seen = new Set();
  // MECHANISM CARDS (2026-12-16): the launcher force-redos these by name every
  // N ticks (proposer sweep / dispatcher inspection). They are permanent agents,
  // not work cards — the supersede faces below must never retire them
  // (measured 04:02: proposer-sweep was retired as "legacy with plan siblings"
  // and the blueprint carrier pipeline silently stopped for 1.5h).
  const MECHANISM_CARD_IDS = new Set(["bl-tide-proposer-sweep", "bl-tide-dispatcher-inspection", "bl-tide-dispatcher-inspection--1.1"]);
  // ORPHAN RETIREMENT (2026-12-16, lane 7/24 诊断): a PLAN-SHAPED change (its
  // tasks.yaml exists) whose ledger row's card id is not declared by that plan
  // can never be dispatched — the runner only dispatches declared ids. Two
  // measured shapes: old numbering after a plan rewrite (--2.2/--4.1/--2.1) and
  // placeholder rows of archived changes (--review/--verify when the archive
  // removed tasks.yaml). Caller passes `planIdsOf: Map<changeId, Set<taskId>>`
  // (the plan's OWN full task ids); absent (old callers/tests) = no retirement.
  if (planIdsOf instanceof Map) {
    // Walk the RAW rows, not the legacy/placeholder buckets: a plan-型 orphan
    // (`--2.2` after a rewrite) goes to `siblingIds` above and never enters
    // those two buckets — reusing them made this face answer 0 on real data
    // (dry-run 2026-12-16 caught it: 4 rows on tide-blueprint-change-impact).
    for (const r of rows) {
      const changeId = r.changeId;
      if (!changeId) continue;
      const declared = planIdsOf.get(changeId);
      if (!(declared instanceof Set)) continue; // legacy md-only change: whole-change card IS its plan
      if (MECHANISM_CARD_IDS.has(r.taskId)) continue;
      if (seen.has(r.taskId) || !LEGACY_PENDING.has(r.status ?? "")) continue;
      if (r.taskId === `bl-${changeId}`) continue; // legacy whole card: sibling face below owns it
      if (declared.has(r.taskId) || r.taskId.endsWith("--merge")) continue; // merge stays (closing card)
      if (!r.taskId.startsWith(`bl-${changeId}--`)) continue; // different change's row: not ours
      // RAW plan ids are ALSO legal: planCardSpecs collapses review+verify into
      // ONE --review-verify card, so `--2.1`(review)/`--3.1`(verify) never appear
      // in its output while being real plan cards. Retiring them would kill live
      // work (dry-run 2026-12-16 caught 12 such false positives).
      if (rawPlanIdsOf?.get(changeId)?.has(r.taskId)) continue;
      seen.add(r.taskId);
      out.push({ taskId: r.taskId, changeId, status: r.status ?? "", siblings: [...declared].sort(), reason: "not_in_current_plan" });
    }
  }
  for (const [changeId, g] of byChange) {
    if (g.siblingIds.size === 0) continue;
    for (const r of [...g.legacy, ...g.placeholders]) {
      if (MECHANISM_CARD_IDS.has(r.taskId)) continue; // launcher-driven agent, never a legacy leftover
      // callers may pass the same card from several views (cards + implementIds
      // + full ledger) — one card retires once, one audit event.
      if (seen.has(r.taskId) || !LEGACY_PENDING.has(r.status ?? "")) continue;
      seen.add(r.taskId);
      out.push({ taskId: r.taskId, changeId, status: r.status ?? "", siblings: [...g.siblingIds].sort() });
    }
  }
  return out;
}

// ── route hit counts (tide-card-harness-routing 1.4 read face) ──────────────
// 「为什么这张卡跑在 X」变成一行计数：对最近 N 次 task.claimed 重放**同一个**
// 解析器（resolveCardHarness，派发/记账共用的那一处），按 ruleId 汇总。
// 规则表里一条都没命中的规则显示 ×0——永远不命中的规则是配置欠账，不是「没这回事」。
export function tallyRouteHits({ claims = [], ruleIds = [] } = {}) {
  const counts = new Map();
  for (const id of [...ruleIds, ESCALATE_VIA]) if (!counts.has(id)) counts.set(id, 0);
  let unrouted = 0;
  for (const c of claims) {
    if (typeof c?.ruleId === "string" && c.ruleId) counts.set(c.ruleId, (counts.get(c.ruleId) ?? 0) + 1);
    else unrouted += 1;
  }
  const rows = [...counts].map(([ruleId, n]) => ({ ruleId, n }));
  if (unrouted > 0) rows.push({ ruleId: "unrouted", n: unrouted });
  return { counts: rows, total: claims.length };
}

const ROUTE_CLAIM_WINDOW = Math.max(1, Math.floor(Number(process.env.TIDE_INSPECT_ROUTE_CLAIMS || 100)));

/** 近 N 次派发的命中计数。解析器不可用 / 单卡解析失败 → unrouted（可见，不静默丢）。 */
async function routeHitsReport({ limit = ROUTE_CLAIM_WINDOW } = {}) {
  const claims = sql(
    `SELECT e.id, e.task_id, e.attempt, COALESCE(t.kind,'implement'), COALESCE(t.card,'{}')
       FROM task_events e JOIN task_ledger t ON t.task_id = e.task_id
      WHERE e.kind = 'task.claimed' ORDER BY e.id DESC LIMIT ${Math.floor(limit)}`,
  ).map((line) => {
    const i = line.indexOf("|");
    const j = line.indexOf("|", i + 1);
    const k = line.indexOf("|", j + 1);
    const l = line.indexOf("|", k + 1);
    return {
      eventId: Number(line.slice(0, i)),
      taskId: line.slice(i + 1, j),
      attempt: Number(line.slice(j + 1, k)) || 0,
      kind: line.slice(k + 1, l) || "implement",
      cardJson: line.slice(l + 1),
    };
  });
  // 换人判定读的是该卡当时已有的 convergence/settled 证据：按 claim 事件 id 截断，
  // 不拿「后来才发生的空转」回头改写旧派的归因。
  const eventsByTask = new Map();
  const ids = [...new Set(claims.map((c) => c.taskId))];
  if (ids.length > 0) {
    for (const line of sql(
      `SELECT id, task_id, COALESCE(attempt,0), kind, COALESCE(detail,'{}')
         FROM task_events WHERE kind IN ('task.convergence','task.settled')
          AND task_id IN (${ids.map((id) => `'${id.replace(/'/g, "''")}'`).join(",")}) ORDER BY id`,
    )) {
      const i = line.indexOf("|");
      const j = line.indexOf("|", i + 1);
      const k = line.indexOf("|", j + 1);
      const l = line.indexOf("|", k + 1);
      let detail = {};
      try { detail = JSON.parse(line.slice(l + 1)); } catch { /* unreadable = no evidence */ }
      const ev = { id: Number(line.slice(0, i)), attempt: Number(line.slice(j + 1, k)) || null, kind: line.slice(k + 1, l), detail };
      const list = eventsByTask.get(line.slice(i + 1, j)) ?? [];
      list.push(ev);
      eventsByTask.set(line.slice(i + 1, j), list);
    }
  }
  let resolveCardHarness = null;
  let harnessConfig = null;
  try {
    ({ resolveCardHarness } = await import("./tide-run-backlog.mjs"));
    const { loadHarnessConfig } = await import("../facet/cli/harness-config.mjs");
    harnessConfig = loadHarnessConfig();
  } catch { /* resolver unavailable → every claim counts as unrouted (visible) */ }
  let ruleIds = [];
  try {
    const policyPath = process.env.TIDE_DISPATCH_POLICY || path.join(os.homedir(), ".facet", "dispatch-policy.json");
    let raw = null;
    try { raw = JSON.parse(readFileSync(policyPath, "utf8")); } catch { /* absent = builtin default */ }
    ruleIds = loadPolicy(raw).rules.map((r) => r.id);
  } catch { /* unreadable policy: buckets come only from what actually hit */ }
  const routed = claims.map((c) => {
    if (!resolveCardHarness) return { taskId: c.taskId, ruleId: null };
    try {
      // claimTask records the POST-claim attempt (next = attempt + 1); dispatch
      // resolved with the pre-claim one.
      const out = resolveCardHarness(
        { taskId: c.taskId, card: JSON.parse(c.cardJson), kind: c.kind, attempt: Math.max(0, c.attempt - 1) },
        { harnessConfig, listEvents: () => (eventsByTask.get(c.taskId) ?? []).filter((e) => e.id < c.eventId) },
      );
      return { taskId: c.taskId, ruleId: out?.ruleId ?? null };
    } catch { return { taskId: c.taskId, ruleId: null }; }
  });
  return { window: claims.length, ...tallyRouteHits({ claims: routed, ruleIds }) };
}

// ── scheduled reader for the human-board probe (add-human-tide-board 2.2) ───
// Review BLOCK 4: scripts/probe-human-board.mjs was a probe nobody read on a
// timer — a broken read face (DB moved, driver missing, posture flipped) would
// wake no one. This inspection is already the timer (drive runs it --apply
// every 15s; the dispatcher reads --json hourly), so the probe hangs here,
// throttled by PROBE_EVERY_MS, its last verdict persisted so a failed run is
// re-printed on every inspection until it heals — not only inside one window.
const PROBE_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "probe-human-board.mjs");
const PROBE_STATE = process.env.TIDE_BOARD_PROBE_STATE || path.join(os.homedir(), ".facet", "tide-board-probe.state.json");
const PROBE_EVERY_MS = Number(process.env.TIDE_BOARD_PROBE_EVERY_MS || 30 * 60_000);
const PROBE_TIMEOUT_MS = Number(process.env.TIDE_BOARD_PROBE_TIMEOUT_MS || 120_000);

export function shouldRunProbe({ lastAt = null, now = Date.now(), everyMs = PROBE_EVERY_MS } = {}) {
  return !Number.isFinite(lastAt) || now - lastAt >= everyMs;
}

export function parseBoardProbeOutput(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* probe prints log lines before the JSON payload */ }
  const start = text.search(/^\{/m);
  if (start >= 0) {
    try { return JSON.parse(text.slice(start)); } catch { /* not a JSON payload */ }
  }
  return null;
}

export function runBoardProbe({ db = DB, now = Date.now(), everyMs = PROBE_EVERY_MS, stateFile = PROBE_STATE, script = PROBE_SCRIPT } = {}) {
  let state = null;
  try { state = JSON.parse(readFileSync(stateFile, "utf8")); } catch { /* first run */ }
  if (!shouldRunProbe({ lastAt: state?.lastAt ?? null, now, everyMs })) return state;
  let rc = -1;
  let summary = null;
  let error = null;
  try {
    const out = execFileSync(process.execPath, [script, "--db", db, "--json"], {
      encoding: "utf8",
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: 32 << 20,
    });
    rc = 0;
    summary = parseBoardProbeOutput(out);
    if (!summary) error = "probe_output_unparseable";
  } catch (err) {
    rc = typeof err?.status === "number" ? err.status : -1;
    error = String(err?.stderr || err?.message || err).trim().split("\n").pop()?.slice(0, 300) ?? "probe_failed";
    summary = parseBoardProbeOutput(err?.stdout);
  }
  const next = {
    lastAt: now,
    rc,
    ok: rc === 0,
    error,
    failedFaces: summary ? ["attention", "stories", "activity"].filter((f) => summary?.[f]?.ok === false) : [],
  };
  try { writeFileSync(stateFile, JSON.stringify(next, null, 2)); } catch { /* best-effort */ }
  return next;
}

async function main() {
  const now = Date.now();

  // ── PHASE 1 · reclaim 快路：永远排在 merge/admit 扫描之前 ───────────────
  // 12-19 08:16 事故现场：12 张 08:06–08:10 claim 的卡随重启被杀，台账停在
  // running、session_budget 未关 → in-flight 守卫拒派、live 18/24。负责回收的
  // `inspect --apply` 却把 orphan 回收排在 ~60 张 merge 卡的 admit 扫描之后
  // （20-40s/张），点火半小时零 reclaim，最后人工 cancel+requeue 12 张才救回。
  // 回收判的是「running 卡 + 该 change 无活 runner」，跟一张 merge 卡能不能合
  // 毫无关系——所以它先算、先落，admit 扫描挪到它后面。
  // `--reclaim-only` 就停在这一段：重启后第一拍一次调用把槽与预算全还回来。
  const runningCards = sql(
    "SELECT task_id, COALESCE(change_id,''), updated_at FROM task_ledger WHERE status='running'",
  ).map((line) => {
    const [taskId, changeId, updatedAt] = line.split("|");
    return { taskId, changeId, updatedAt: Number(updatedAt), runnerAlive: runnerAliveFor(changeId) };
  });
  const budgetRows = sql(
    `SELECT b.session_id, COALESCE(b.task_id,''), b.opened_at, COALESCE(t.status,''), COALESCE(t.change_id,''), COALESCE(t.updated_at,0)
       FROM session_budget b LEFT JOIN task_ledger t ON t.task_id = b.task_id
      WHERE b.closed_at IS NULL ORDER BY b.opened_at DESC`,
  ).map((line) => {
    const [sessionId, taskId, openedAt, taskStatus, changeId, taskUpdatedAt] = line.split("|");
    return { sessionId, taskId, openedAt: Number(openedAt), taskStatus, changeId, taskUpdatedAt: Number(taskUpdatedAt), runnerAlive: runnerAliveFor(changeId) };
  });
  // The ceiling inspect reports must be the SAME ceiling the dispatcher enforces
  // (SESSION_BUDGET_DEFAULTS.maxLive = 24, env-overridable). A bare `|| 10` here
  // reported "over ceiling" whenever >10 sessions were live in a shell that had
  // not exported TIDE_SESSION_MAX_LIVE — a false red in the inspection face.
  const maxLive = sessionBudgetLimits().maxLive;
  // 429-failed 卡（settle 证据命中 rate_limit）也属于 PHASE 1 可逆回收：
  // 只读 failed 的 evidence_ref，不掺 admit 结果。普通 failed 卡不入选。
  let rateLimitedFailed = [];
  try {
    rateLimitedFailed = sql(
      "SELECT task_id, COALESCE(CAST(evidence_ref AS TEXT),'') FROM task_ledger WHERE status='failed' AND change_id IS NOT NULL",
    ).map((line) => {
      const i = line.indexOf("|");
      return { taskId: line.slice(0, i), evidence: line.slice(i + 1) };
    }).filter((x) => x.taskId && environmentFailureReason(x.evidence) === "rate_limit");
  } catch { rateLimitedFailed = []; } // 旧测试夹具/旧库无 evidence_ref 列：这一面不参与
  // 只喂 running 卡与预算行：回收计划**不读** staleMerge / admit 的任何结果。
  const reclaimPlan = planInspection({ runningCards, budgetRows, rateLimitedFailed, now, graceMs, liveSessions: budgetRows.length, maxLive });
  let healed = 0;
  // 落账结果整块留着：covered（已被 reclaim 覆盖的预算行）与 failed（写不进去）
  // 都要出现在输出与退出码里，不能只看 healed。
  let healResult = { healed: 0, reclaimed: [], covered: [], closed: [], requeued429: [], failed: [] };
  if (apply && (reclaimPlan.reclaim.length || reclaimPlan.closeBudget.length || reclaimPlan.rateLimitedFailed.length)) {
    configureWaveLedgerDb(DB);
    healResult = { ...healResult, ...healReclaim({ reclaim: reclaimPlan.reclaim, closeBudget: reclaimPlan.closeBudget, now }) };
    healed += healResult.healed;
    if (reclaimPlan.rateLimitedFailed.length) {
      const r429 = healRateLimitedFailed(reclaimPlan.rateLimitedFailed, { now });
      if (r429.requeued.length) {
        healResult.requeued429 = r429.requeued;
        healResult.reclaimed = [...(healResult.reclaimed ?? []), ...r429.requeued];
      }
      healResult.failed = [...(healResult.failed ?? []), ...r429.failed];
      healed += r429.healed;
    }
  }
  if (reclaimOnly) {
    const out = {
      db: DB, graceMs, apply, reclaimOnly: true, healed,
      runningCards: runningCards.length, openSessions: budgetRows.length,
      reclaim: reclaimPlan.reclaim, closeBudget: reclaimPlan.closeBudget,
      rateLimited429: reclaimPlan.rateLimitedFailed, covered: healResult.covered, failed: healResult.failed,
    };
    if (asJson) {
      console.log(JSON.stringify(out, null, 2));
    } else {
      const dirty = out.reclaim.length + out.closeBudget.length + out.rateLimited429.length;
      console.log(`tide inspect --reclaim-only${apply ? " --apply" : ""}: running=${out.runningCards} sessions=${out.openSessions} reclaim=${out.reclaim.length} budget-leak=${out.closeBudget.length} rate-limited-failed=${out.rateLimited429.length}${apply ? ` healed=${healed}${out.covered.length ? ` covered=${out.covered.length}` : ""}${out.failed.length ? ` FAILED=${out.failed.length}` : ""}` : dirty ? " [report-only; --apply to heal]" : " (clean)"}`);
      for (const r of out.rateLimited429) console.log(`  ${apply ? "✓ requeued 429" : "✗ failed-429"} ${r.taskId}`);
      for (const c of out.reclaim) console.log(`  ${apply ? "✓ reclaimed" : "✗ orphan-runner"} ${c.taskId}（${Math.round(c.ageMs / 1000)}s 无 runner）`);
      for (const b of out.closeBudget) console.log(`  ${apply ? "✓ closed session" : "✗ budget-leak"} ${b.sessionId}（task=${b.taskId || "?"} status=${b.taskStatus || "?"}）`);
      for (const f of out.failed) console.error(`  ✗ 落账失败 ${f.kind} ${f.id}: ${f.error}`);
    }
    // 写不进去就不是「槽已还回来」：非 0 退出（1 = 仍有问题未治好），
    // 否则重启后的第一拍会带着 12 张僵死卡继续跑而没人知道。
    if (apply && healResult.failed.length) return 1;
    return !apply && out.reclaim.length + out.closeBudget.length + out.rateLimited429.length > 0 ? 1 : 0;
  }

  const staleOffered = sql(
    `SELECT t.task_id, t.wave_id, t.created_at FROM task_ledger t
       JOIN wave_ledger w ON w.wave_id = t.wave_id
      WHERE t.status = 'offered' AND w.status = 'closed'
        AND t.task_id NOT IN (SELECT task_id FROM task_claims WHERE status = 'active')
      ORDER BY t.created_at`,
  ).map((line) => {
    const [taskId, waveId, createdAt] = line.split("|");
    return { taskId, waveId, createdAt: Number(createdAt) };
  });

  // tide-legacy-card-supersede: sibling evidence comes from ALL rows of the
  // candidate changes (done siblings still count), so one query per candidate
  // change is the exact, LIKE-wildcard-free read.
  const legacyChangeIds = [...new Set(sql(
    `SELECT DISTINCT change_id FROM task_ledger
      WHERE status IN ('ready','queued','offered','blocked')
        AND change_id IS NOT NULL AND task_id = 'bl-' || change_id`,
  ))];
  // Placeholder ghosts live on changes whose WHOLE-change card may already be
  // terminal (done/cancelled) — the legacyChangeIds scan above only finds live
  // whole cards, so widen the candidate set to every change carrying a
  // `--review`/`--verify` placeholder in a pending state.
  const placeholderChangeIds = [...new Set(sql(
    `SELECT DISTINCT change_id FROM task_ledger
      WHERE status IN ('ready','queued','offered','blocked') AND change_id IS NOT NULL
        AND (task_id = 'bl-' || change_id || '--review' OR task_id = 'bl-' || change_id || '--verify')`,
  ))];
  // ORPHAN face (2026-12-16): every plan-shaped change with ANY live ledger row —
  // the two scans above only find legacy-whole-card changes and placeholder
  // pairs, so a plan-shaped change whose live rows are all OLD numbering
  // (`--2.2` after a rewrite) never entered this scan at all (the judge's
  // domain was narrower than its name). One DISTINCT query; the plan-id
  // comparison happens in planLegacySupersede.
  const orphanCandidateIds = [...new Set(sql(
    `SELECT DISTINCT change_id FROM task_ledger
      WHERE change_id IS NOT NULL AND status IN ('ready','queued','offered','blocked')`,
  ))];
  const scanIds = [...new Set([...legacyChangeIds, ...placeholderChangeIds, ...orphanCandidateIds])];
  let legacySupersede = [];
  if (scanIds.length > 0) {
    const planChanges = new Set((() => {
      try {
        const dir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "openspec", "changes");
        return readdirSync(dir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name !== "archive")
          .filter((d) => existsSync(path.join(dir, d.name, "tasks.yaml")))
          .map((d) => d.name);
      } catch { return []; }
    })());
    const rows = [];
    for (const cid of scanIds) {
      for (const line of sql(`SELECT task_id, status FROM task_ledger WHERE change_id='${cid.replace(/'/g, "''")}'`)) {
        const [taskId, status] = line.split("|");
        rows.push({ taskId, changeId: cid, status });
      }
    }
    // planIdsOf: the declared full task-id set of every plan-shaped change —
    // the orphan-retirement face compares ledger rows against it.
    const planIdsOf = new Map();
    const rawPlanIdsOf = new Map();
    for (const cid of planChanges) {
      try {
        const dir = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "openspec", "changes");
        const plan = loadTaskPlanFile(path.join(dir, cid, "tasks.yaml"), { changeId: cid });
        planIdsOf.set(cid, new Set(planCardSpecs({ plan, changeId: cid, taskIdPrefix: "bl" }).map((sp) => sp.taskId)));
        rawPlanIdsOf.set(cid, new Set((plan.tasks ?? []).map((t) => `bl-${cid}--${t.id}`)));
      } catch { /* unreadable plan: no retirement for this change */ }
    }
    legacySupersede = planLegacySupersede({ rows, planChanges, planIdsOf, rawPlanIdsOf });
  }

  const staleEvidence = sql(
    `SELECT t.task_id, e.detail FROM task_ledger t
       JOIN task_events e ON e.id = (SELECT MAX(e2.id) FROM task_events e2
         WHERE e2.task_id = t.task_id AND e2.kind = 'task.gate')
      WHERE t.evidence_ref IS NOT NULL
        AND json_extract(t.evidence_ref,'$.gateVerdict') IS NOT NULL
        AND json_extract(t.evidence_ref,'$.missing') IS NULL`,
  ).map((line) => {
    const i = line.indexOf("|");
    const taskId = line.slice(0, i);
    let d = {};
    try { d = JSON.parse(line.slice(i + 1)); } catch { /* unreadable = skip the row */ }
    return { taskId, missing: Array.isArray(d.missing) ? d.missing : [], checks: Array.isArray(d.checks) ? d.checks : [] };
  }).filter((e) => e.missing.length > 0);

  // stale-blocked merge cards: blocked merge whose change admission NOW passes.
  //
  // PERFORMANCE (measured 2026-12-19): this used to spawn `node tide.mjs admit`
  // once per merge card — 55 cards × 1.75-4.44s = the whole inspect run ran
  // 120-148s, over the story probe's 120s budget, so the anchor read "inspect
  // --json 读不出" (a timeout wearing a product-failure mask). The judgment
  // itself is a pure function over rows we already have in this process, so one
  // read pass answers all 55: no child processes, and no per-card gate-detail
  // read (gateVerdictOf only needs `evidence_ref`, and a `can-merge` answer here
  // is `missing.length === 0`, which does not consult the ciOnly downgrade).
  //
  // recordEvent is null ON PURPOSE: inspect is a read-only report unless
  // --apply, and `mergeGateFor` writes `task.merge_admission` when it is given a
  // sink. Writing 55 admission events from a dry inspection would be a silent
  // state change.
  const staleMerge = [];
  {
    const cards = sql(
      `SELECT task_id, change_id FROM task_ledger WHERE status IN ('blocked','queued') AND task_id LIKE '%--merge' AND change_id IS NOT NULL`,
    ).map((line) => {
      const i = line.indexOf("|");
      return { taskId: line.slice(0, i), changeId: line.slice(i + 1) };
    });
    if (cards.length) {
      const { collectAcrossWaves, latestGateEvent } = await import("./tide.mjs");
      const { mergeGateFor } = await import("../server/tide-task-plan.js");
      const { loadCommitmentGate } = await import("../lib/commitment-chain-store.js");
      const ledger = await import("../lib/wave-ledger.js");
      const judged = new Set();
      for (const { changeId } of cards) {
        // One change may own several merge-looking rows; judging it once is the
        // whole point of the batch.
        if (judged.has(changeId)) continue;
        judged.add(changeId);
        let ok = false;
        try {
          const found = collectAcrossWaves(ledger, changeId);
          if (!found) continue;
          const tasks = found.tasks.filter((t) => t?.changeId === changeId);
          const reviews = ledger.listReviewsAcrossWaves(changeId);
          // 同一把尺子：admit 的 A7 硬闸（tide-commitment-chain-gate）也在这里判，
          // 否则「admission NOW passes」会把被缺链挡住的 merge 卡误收成 stale。
          const commitment = loadCommitmentGate(changeId);
          // 与 `tide admit` 同口径的 verify 回退证据（2026-12-24）：combined 判官卡
          // （--review-verify）的 verify 段证据只存在它的 task.gate 事件里，不传
          // gateDetailOf 时 mergeGateFor 永远判 missing:["verify"] → 这类 change 的
          // queued merge 卡永远不会被 inspect 收成 stale（实历 5 张 35h 卡死）。
          const gateDetails = new Map();
          for (const t of tasks.filter((x) => (x.kind ?? "implement") === "implement" || String(x.taskId ?? "").endsWith("--review-verify"))) {
            gateDetails.set(t.taskId, latestGateEvent(ledger.listTaskEvents(t.taskId, { kinds: ["task.gate", "task.requeue"] })));
          }
          const result = mergeGateFor({
            changeId, tasks, reviews, recordEvent: null, commitment,
            gateDetailOf: (taskId) => gateDetails.get(taskId) ?? null,
          });
          ok = result?.ok === true && Array.isArray(result?.missing) && result.missing.length === 0;
        } catch { /* cannot judge this change → leave the card as it is */ continue; }
        if (!ok) continue;
        for (const c of cards) if (c.changeId === changeId) staleMerge.push({ taskId: c.taskId, changeId });
      }
    }
  }
  // stale-pass blocked cards: the LATEST gate event verdict=pass with missing=[]
  // proves the four checks passed; a later `unknown` event (e.g. a worktree-regate
  // after the lane worktree was deleted) is not a judgement and MUST NOT retract
  // a recorded pass. Measured 2026-12-15 (2 cards): pass filed twice, row stayed
  // blocked, change never terminal → archive/admit blind. Heal: walk the legal
  // blocked→ready edge, then completeTask with the recorded pass checks.
  const stalePass = [];
  {
    for (const line of sql(
      `SELECT t.task_id FROM task_ledger t
        WHERE t.status='blocked' AND EXISTS (
          SELECT 1 FROM task_events e WHERE e.task_id=t.task_id AND e.kind='task.gate'
            AND json_extract(e.detail,'$.verdict')='pass' AND json_extract(e.detail,'$.missing')='[]')
          AND (SELECT json_extract(e.detail,'$.verdict') FROM task_events e WHERE e.task_id=t.task_id AND e.kind='task.gate' ORDER BY e.id DESC LIMIT 1)='pass'`,
    )) {
      const taskId = String(line).trim();
      if (taskId) stalePass.push({ taskId });
    }
  }
  // 回收面已在 PHASE 1 算完并（--apply 时）落完账：这里只补其余面，绝不重算
  // reclaim —— 重算等于给「回收依赖 admit 扫描」留了一条后门。
  const plan = {
    ...reclaimPlan,
    reclaimStaleOffered: staleOffered.map((t) => ({ taskId: t.taskId, waveId: t.waveId, ageMs: now - (t.createdAt ?? 0) })),
    staleEvidence,
    staleMerge,
    stalePass,
  };
  // The probe is read-side only (a broken read face is what it detects), so it
  // runs on every inspection path, throttle permitting.
  const probe = runBoardProbe({ db: DB, now });
  const nodeLeases = staleNodeLeases({ now });
  let routeHits = null;
  try { routeHits = await routeHitsReport(); } catch (err) { routeHits = { error: String(err?.message ?? err) }; }

  // ── story declaration coverage scan (warn-level, report-only) ────────────
  // Scans all non-archived openspec changes for: scenarios declared in blueprint
  // but absent from acceptance.yaml (coverage gap), and proposal stories absent
  // from acceptance.yaml (narrative drift). warn-level only — never blocks.
  const repoRoot = path.resolve(path.dirname(path.dirname(fileURLToPath(import.meta.url))));
  const openspecChangesDir = path.join(repoRoot, "openspec", "changes");
  const storyDeclCoverage = [];
  if (existsSync(openspecChangesDir)) {
    try {
      const blueprints = loadBlueprints(repoRoot).map((b) => ({ product: b.product ?? b.rel, doc: b.doc }));
      for (const entry of readdirSync(openspecChangesDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name === "archive") continue;
        const changeId = entry.name;
        const changeDir = path.join(openspecChangesDir, changeId);
        // Read proposal.md stories
        let proposalText = "";
        try { proposalText = readFileSync(path.join(changeDir, "proposal.md"), "utf8"); } catch { /* no proposal */ }
        const declParse = parseChangeStoryDeclaration(proposalText);
        const proposalStories = declParse.stories ?? [];
        const storyNone = declParse.storyNone ?? false;
        if (proposalStories.length === 0) continue;
        // Read acceptance.yaml
        const decl = readAcceptanceDecl(changeDir);
        if (!decl.ok) continue;
        // Coverage
        const cov = checkScenarioCoverage({ changeId, proposalStories, acceptanceDecl: decl, blueprints });
        // Drift
        const drift = checkNarrativeDrift({ changeId, proposalStories, acceptanceDecl: decl, storyNone });
        if (cov.warnings.length > 0 || drift.warnings.length > 0) {
          storyDeclCoverage.push({ changeId, coverageWarnings: cov.warnings, driftWarnings: drift.warnings });
        }
      }
    } catch (err) {
      // Scan is report-only; a read failure is not an inspection failure.
      storyDeclCoverage.push({ error: String(err?.message ?? err) });
    }
  }

  if (!apply) {
    if (asJson) {
      console.log(JSON.stringify({ db: DB, graceMs, apply, runningCards: runningCards.length, openSessions: budgetRows.length, ...plan, legacySupersede, boardProbe: probe, nodeLeases, routeHits, storyDeclCoverage }, null, 2));
    } else {
      console.log(`tide inspect${plan.reclaim.length || plan.closeBudget.length || plan.reclaimStaleOffered.length || legacySupersede.length || plan.overCeiling ? "" : " (clean)"}: running=${runningCards.length} sessions=${budgetRows.length} reclaim=${plan.reclaim.length} budget-leak=${plan.closeBudget.length} legacy-supersede=${legacySupersede.length} over-ceiling=${plan.overCeiling ? plan.overCeiling.over : 0}${plan.reclaim.length || plan.closeBudget.length || plan.reclaimStaleOffered.length || legacySupersede.length || plan.overCeiling ? " [report-only; --apply to heal]" : ""}`);
      if (routeHits) {
        console.log(routeHits.error
          ? `  路由命中: 读面失败 — ${routeHits.error}`
          : `  路由命中（近 ${routeHits.total} 次派发）: ${routeHits.counts.map((c) => `${c.ruleId}×${c.n}`).join(" ")}`);
      }
      for (const r of plan.rateLimitedFailed ?? []) console.log(`  ✗ failed-429 ${r.taskId}（settle 证据命中限流，--apply 将回 ready）`);
      for (const r of plan.reclaim) console.log(`  ✗ orphan-runner ${r.taskId}（${Math.round(r.ageMs / 1000)}s 无 runner）`);
      for (const b of plan.closeBudget) console.log(`  ✗ budget-leak ${b.sessionId}（task=${b.taskId || "?"} status=${b.taskStatus || "?"}）`);
      for (const s of legacySupersede) console.log(`  ✗ legacy-card ${s.taskId}（change 已有分卡 ${s.siblings.length} 张：${s.siblings.join(",")}）`);
      for (const s of plan.reclaimStaleOffered) console.log(`  ✗ stale-offered ${s.taskId}（波次 ${s.waveId} 已关闭，悬空 ${Math.round(s.ageMs / 1000)}s）`);
      for (const e of plan.staleEvidence ?? []) console.log(`  ✗ evidence_ref 缺 missing：${e.taskId}（将从最新 gate 事件回填）`);
      if (plan.overCeiling) console.log(`  ✗ over-ceiling live=${plan.overCeiling.liveSessions} > maxLive=${plan.overCeiling.maxLive}（活会话越限，只报不治）`);
      for (const n of nodeLeases.stale) console.log(`  ✗ node-lease ${n.name} 心跳龄期 ${Math.round(n.ageMs / 1000)}s（kubelet 可能已死而 Ready 仍 True）`);
      if (probe && !probe.ok) console.log(`  ✗ board-probe rc=${probe.rc}${probe.failedFaces.length ? ` faces=${probe.failedFaces.join(",")}` : ""}${probe.error ? ` — ${probe.error}` : ""}（人看板读面探针失败）`);
      for (const gap of storyDeclCoverage) {
        if (gap.error) { console.log(`  ✗ story-decl-scan error: ${gap.error}`); continue; }
        for (const w of gap.coverageWarnings) console.log(`  ✗ story-coverage ${gap.changeId}: ${w.message}`);
        for (const w of gap.driftWarnings) console.log(`  ✗ story-drift ${gap.changeId}: ${w.message}`);
      }
    }
    return plan.reclaim.length || plan.closeBudget.length || (plan.rateLimitedFailed ?? []).length || plan.reclaimStaleOffered.length || (plan.staleEvidence ?? []).length || legacySupersede.length || plan.overCeiling || nodeLeases.stale.length || (probe && !probe.ok) ? 1 : 0;
  }

  configureWaveLedgerDb(DB);
  // reclaim / closeBudget 已在 PHASE 1 落账（healReclaim），此处不再重跑：
  // 让回收只发生在一个地方，判据（healReclaim 的调用点先于 admit 扫描）才站得住。
  for (const m of plan.staleMerge ?? []) {
    // merge 卡 blocked **或 queued** ∧ admit 可合 = 状态没跟上事实。两个面：
    // blocked 是旧准入摘要残留；queued 是 needs 已在别处满足但波次已关、没人
    // offer 它（offerQueuedCards 只跑当前 dispatch 波）。steward 只收
    // ready/offered，两类都会永远等。2026-12-14 二次普查：blocked 10 张 +
    // queued 4 张同形态。转 ready 让下一拍 steward 确定性 regate 收口。
    try {
      const tid = m.taskId.replace(/'/g, "''");
      sqlExec(`UPDATE task_ledger SET status='ready', updated_at=${now} WHERE task_id='${tid}' AND status IN ('blocked','queued');
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.stale_merge_unblocked','{"via":"tide inspect","reason":"admit passing, stale blocked summary"}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const p of plan.stalePass ?? []) {
    // 最新 gate 判词是 pass/missing=[] 的 blocked 卡：判词有效、状态没跟上。
    // 之后出现的 unknown 事件（lane worktree 已删后的 worktree 面 regate）
    // 不是判词，不能撤销已记录的 pass。走合法边 blocked→ready，再用**已记录
    // 的 pass checks** 调 completeTask 收口（确定性，不重判、不再探测）。
    try {
      const tid = p.taskId.replace(/'/g, "''");
      const raw = sql(`SELECT detail FROM task_events WHERE task_id='${tid}' AND kind='task.gate' AND json_extract(detail,'$.verdict')='pass' AND json_extract(detail,'$.missing')='[]' ORDER BY id DESC LIMIT 1`)[0];
      const gate = raw ? JSON.parse(raw) : null;
      if (!gate || !Array.isArray(gate.checks)) continue;
      sqlExec(`UPDATE task_ledger SET status='ready', updated_at=${now} WHERE task_id='${tid}' AND status='blocked';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.stale_pass_unblocked','{"via":"tide inspect","reason":"latest gate verdict=pass, status lagging"}',${now});`);
      const done = completeTask(p.taskId, { gate: { verdict: "pass", checks: gate.checks } });
      if (done?.ok === false) console.error(`  ! stale-pass ${p.taskId}: completeTask ${done.code ?? "failed"}`);
      healed += 1;
    } catch (e) { console.error(`  ! stale-pass ${p.taskId}: ${e.message}`); }
  }
  for (const e of plan.staleEvidence ?? []) {
    // evidence_ref written by the pre-2026-12-14 refreshEvidenceGate lacked
    // `missing`/`checks` — the ci-wait skip's dual read sees an empty missing
    // and fails open, so the card keeps whole-round re-running. Backfill from
    // the latest gate event (the authoritative trail).
    try {
      const tid = e.taskId.replace(/'/g, "''");
      const missingJson = JSON.stringify(e.missing).replace(/'/g, "''");
      const checksJson = JSON.stringify(e.checks).replace(/'/g, "''");
      // PG 侧 evidence_ref 是 JSONB：jsonb_set 两次；SQLite 保持 json_set/json()。
      const backfillSql = isPgBackend()
        ? `UPDATE task_ledger SET evidence_ref = jsonb_set(jsonb_set(COALESCE(evidence_ref, '{}'::jsonb), '{missing}', '${missingJson}'::jsonb), '{checks}', '${checksJson}'::jsonb)
             WHERE task_id='${tid}' AND (evidence_ref ->> 'missing') IS NULL;
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.evidence_ref_backfilled','{"via":"tide inspect"}',${now});`
        : `UPDATE task_ledger SET evidence_ref = json_set(evidence_ref,
             '$.missing', json('${missingJson}'),
             '$.checks', json('${checksJson}'))
           WHERE task_id='${tid}' AND json_extract(evidence_ref,'$.missing') IS NULL;
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.evidence_ref_backfilled','{"via":"tide inspect"}',${now});`;
      sqlExec(backfillSql);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const r of plan.rateLimitedFailed ?? []) console.log(`  ✓ requeued 429 ${r.taskId}（task.requeued_env_429）`);
  for (const s of plan.reclaimStaleOffered) {
    try {
      const tid = s.taskId.replace(/'/g, "''");
      sqlExec(`UPDATE task_ledger SET status='queued', updated_at=${now} WHERE task_id='${tid}' AND status='offered';
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.stale_offered_reclaimed','{"via":"tide inspect","waveId":"${s.waveId}","ageMs":${s.ageMs}}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }
  for (const s of legacySupersede) {
    try {
      const tid = s.taskId.replace(/'/g, "''");
      // Audit trail, not a delete (design D1): the event names the split cards
      // that took over, so the next investigation does not start from scratch.
      const detail = JSON.stringify({ via: "tide inspect", changeId: s.changeId, siblings: s.siblings }).replace(/'/g, "''");
      sqlExec(`UPDATE task_ledger SET status='cancelled', lease_owner=NULL, lease_expires_at=NULL, updated_at=${now}
             WHERE task_id='${tid}' AND status IN ('ready','queued','offered','blocked');
           INSERT INTO task_events (task_id, kind, detail, at) VALUES ('${tid}','task.legacy_card_superseded','${detail}',${now});`);
      healed += 1;
    } catch { /* leave visible; next round retries */ }
  }

  if (asJson) {
    console.log(JSON.stringify({ db: DB, graceMs, apply, healed, ...plan, coveredByReclaim: healResult.covered, healFailed: healResult.failed, legacySupersede, boardProbe: probe, nodeLeases, routeHits }, null, 2));
  } else {
    console.log(`tide inspect --apply: healed=${healed} reclaim=${plan.reclaim.length} budget-leak=${plan.closeBudget.length}${healResult.covered.length ? ` covered=${healResult.covered.length}` : ""} legacy-supersede=${legacySupersede.length}${healResult.failed.length ? ` FAILED=${healResult.failed.length}` : ""}${healed === 0 && !healResult.failed.length ? " (clean)" : ""}`);
    for (const r of plan.reclaim) console.log(`  ✓ reclaimed ${r.taskId}`);
    for (const b of plan.closeBudget) console.log(`  ✓ closed session ${b.sessionId}`);
    for (const s of plan.reclaimStaleOffered) console.log(`  ✓ reclaimed stale-offered ${s.taskId}（波次 ${s.waveId}）`);
    for (const s of legacySupersede) console.log(`  ✓ superseded legacy-card ${s.taskId}（分卡 ${s.siblings.length} 张）`);
    for (const f of healResult.failed) console.error(`  ✗ 落账失败 ${f.kind} ${f.id}: ${f.error}`);
    if (probe && !probe.ok) console.log(`  ✗ board-probe rc=${probe.rc}${probe.failedFaces.length ? ` faces=${probe.failedFaces.join(",")}` : ""}${probe.error ? ` — ${probe.error}` : ""}（人看板读面探针失败）`);
  }
  // 回收落账写不进去 = 槽没还回来：这一拍必须非 0，不能报成「已治好」。
  if (healResult.failed.length) return 1;
  return probe && !probe.ok ? 1 : 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  // process.exit() DISCARDS buffered stdout. The --json plan is ~89 KB, and
  // piped to a consumer (a probe's spawnSync) only ~52 KB arrived before the
  // process died, so the reader parsed a truncated object and reported
  // "tide-inspect --json 读不出" — a stdout-flush bug wearing a product-failure
  // mask. Measured 2026-12-19: `--json > file` = 88909 bytes, valid JSON; the
  // same command through spawnSync = 51956 bytes, "Unterminated string".
  // Exit only after the write flushes; the timer is a bounded escape from a
  // reader that holds the pipe open (never let a stuck pipe hang the probe).
  const finish = (code) => {
    const bail = setTimeout(() => process.exit(code), 5000);
    bail.unref?.();
    process.stdout.write("", () => {
      clearTimeout(bail);
      process.exit(code);
    });
  };
  main().then(finish).catch((err) => {
    console.error(`tide-inspect: ${err?.stack ?? err}`);
    finish(2);
  });
}
