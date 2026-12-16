// ── facet task 子命令族（openspec: facet-task-dashboard-interaction 1.2） ──
//
// CLI 面的 task 交互：list / show / ask / cancel
// - 数据源 = tide 台账（与看板同源）
// - 写动作复用 tide 既有函数（ledger.cancelTask / ledger.recordAskEvent），不复制逻辑
// - --json 输出一行结构化对象（供 AI/CI 消费）

import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import * as ledger from "../../lib/wave-ledger.js";
import { runCwdOf } from "../../server/tide-task-card.js";

/** 台账路径：TIDE_DB > ~/.facet/tide.db（与 tide CLI / 看板同源） */
export function resolveDbPath({ create = true } = {}) {
  const p = process.env.TIDE_DB || path.join(homedir(), ".facet", "tide.db");
  if (create) mkdirSync(path.dirname(p), { recursive: true });
  return path.resolve(p);
}

/** 配置并返回 ledger（供测试/CLI 复用） */
export function configureLedger(dbPath = null) {
  const db = dbPath ?? resolveDbPath();
  ledger.configureWaveLedgerDb(db);
  return { ledger, dbPath: db };
}

/** 任务列表：按波次聚合，字段与看板一致 */
export async function taskList({ waveId = null, all = false, json = false, dbPath = null } = {}) {
  const { ledger, dbPath: resolvedDb } = configureLedger(dbPath);
  const waves = ledger.listWaves({});
  const ids = waveId ? [waveId] : (all ? [...waves] : waves.slice(0, 10));

  const rows = ids.map((wid) => {
    const tasks = ledger.listTaskLedger(wid) ?? [];
    return { waveId: wid, tasks: tasks.map((t) => ({
      taskId: t.taskId,
      changeId: t.changeId,
      waveId: t.waveId,
      clusterId: t.clusterId,
      kind: t.kind,
      status: t.status,
      attempt: t.attempt,
      repo: t.repo,
      baseSha: t.baseSha,
      branch: t.branch,
      deliverable: t.deliverable,
      needs: Array.isArray(t.needs) ? t.needs : [],
      acceptance: Array.isArray(t.acceptance) ? t.acceptance : [],
      fileWhitelist: Array.isArray(t.fileWhitelist) ? t.fileWhitelist : [],
      runCwd: runCwdOf(t),
      assignTo: t.assignTo,
      leaseOwner: t.leaseOwner,
      leaseExpiresAt: t.leaseExpiresAt,
      heartbeatAt: t.heartbeatAt,
      evidenceRef: t.evidenceRef,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    })) };
  });

  if (json) {
    console.log(JSON.stringify({ db: resolvedDb, waves: rows }));
    return { ok: true, db: resolvedDb, waves: rows };
  }

  if (rows.length === 0 || rows.every((r) => r.tasks.length === 0)) {
    console.log(`facet task: 无任务（db ${resolvedDb}）。用 facet tide dispatch 起一个。`);
    return { ok: true, db: resolvedDb, waves: rows };
  }

  for (const wave of rows) {
    if (!wave.tasks.length) continue;
    console.log(`\n# wave ${wave.waveId}`);
    for (const t of wave.tasks) {
      const events = ledger.listTaskEvents(t.taskId) ?? [];
      const { verdict } = gateView(t, events);
      const mark = statusMark(t.status);
      console.log(`  ${t.changeId ?? t.taskId}  ${mark} [${t.status}]  gate=${verdict ?? "未判"}  (${t.taskId})`);
    }
  }
  if (!waveId && !all && waves.length > ids.length) {
    console.log(`\n（只看了最近 ${ids.length} 个波次，共 ${waves.length} 个；--all 看全部）`);
  }
  return { ok: true, db: resolvedDb, waves: rows };
}

/** 任务详情：acceptance/白名单/runCwd/事件时间线 */
export async function taskShow({ taskId, all = false, json = false, dbPath = null } = {}) {
  if (!taskId) throw new Error("taskShow requires taskId");
  const { ledger, dbPath: resolvedDb } = configureLedger(dbPath);
  const t = ledger.getTask(taskId);
  if (!t) throw new Error(`台账没有这个任务：${taskId}`);

  const events = ledger.listTaskEvents(taskId) ?? [];
  const runCwd = runCwdOf(t);

  if (json) {
    const out = {
      db: resolvedDb,
      task: {
        taskId: t.taskId,
        changeId: t.changeId,
        waveId: t.waveId,
        clusterId: t.clusterId,
        kind: t.kind,
        status: t.status,
        attempt: t.attempt,
        repo: t.repo,
        baseSha: t.baseSha,
        branch: t.branch,
        deliverable: t.deliverable,
        needs: Array.isArray(t.needs) ? t.needs : [],
        acceptance: Array.isArray(t.acceptance) ? t.acceptance : [],
        fileWhitelist: Array.isArray(t.fileWhitelist) ? t.fileWhitelist : [],
        runCwd,
        assignTo: t.assignTo,
        leaseOwner: t.leaseOwner,
        leaseExpiresAt: t.leaseExpiresAt,
        heartbeatAt: t.heartbeatAt,
        evidenceRef: t.evidenceRef,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      },
      events,
    };
    console.log(JSON.stringify(out));
    return { ok: true, ...out };
  }

  const { verdict, missing, failed } = gateView(t, events);
  const gateHuman = verdict
    ? (verdict === "pass" ? "四项检查全过，可以合" : verdict === "block" ? "有检查明确没过，不能合" : verdict === "unknown" ? "判不出（不算过），先补证据" : "codeable 全过、环境尾巴没验（不算过）")
    : "未判 — 收敛后才出 gate 结论";
  const detail = missing.length ? `；缺 ${missing.join(" / ")}` : failed.length ? `；没过 ${failed.join(" / ")}` : "";

  console.log(`${t.changeId ?? t.taskId}  ${statusMark(t.status)} [${t.status}]  gate=${verdict ?? "未判"}  (${t.taskId})`);
  console.log(`gate: ${verdict ?? "未判"} — ${gateHuman}${detail}`);
  console.log(`runCwd: ${runCwd ?? "(无记录——升级前派发的任务；tide ask 需要 --cwd)"}`);

  const total = events.length;
  if (!total) {
    console.log("事件: （无）");
    return { ok: true, db: resolvedDb, task: t, events: [] };
  }
  const shown = all ? events : events.slice(-10);
  console.log(`事件: 共 ${total} 条${all ? "" : `，显示最近 ${shown.length} 条（--all 看全部，--json 给全量对象）`}`);
  for (const e of shown) {
    const at = e?.at ? new Date(e.at).toISOString().slice(11, 19) : "";
    const kind = e?.kind ?? "";
    const detailStr = JSON.stringify(e?.detail ?? "").slice(0, 100);
    console.log(`  ${at} ${kind} ${detailStr}`);
  }
  return { ok: true, db: resolvedDb, task: t, events };
}

/** 追问续会话：复用 tide 的 ask 路径（记 task.ask + facet chat --resume） */
export async function taskAsk({ taskId, text, harness = "acp", model = null, cwd = null, sessionId = null, json = false, dbPath = null, chatExec = null } = {}) {
  if (!taskId || !text) throw new Error("taskAsk requires taskId and text");
  const { ledger, dbPath: resolvedDb } = configureLedger(dbPath);
  const t = ledger.getTask(taskId);
  if (!t) throw new Error(`台账没有这个任务：${taskId}`);

  // 解析会话 ID：优先传入的，其次台账记录的 task.session 事件
  const resolvedSid = sessionId ?? (ledger.listTaskEvents(taskId).find((e) => e.kind === "task.session")?.detail?.facetSessionId) ?? t.facetSessionId ?? t.gate?.facetSessionId ?? null;

  // 解析工作目录：显式 --cwd > 任务 runCwd > 报错
  let work = cwd;
  if (!work) {
    const rc = runCwdOf(t);
    if (rc) work = rc;
  }
  if (!work) {
    const err = new Error("该任务无 runCwd 记录（升级前派发），不猜目录——用 --cwd <worker 的 worktree> 指定后重试。");
    err.code = "TASK_RUN_CWD_MISSING";
    throw err;
  }
  if (!existsSync(work)) {
    throw new Error(`会话目录不存在：${work}（worktree 可能已删）——用 --cwd 指定实际目录。`);
  }

  // 记 task.ask 事件（源为 cli），失败不阻断
  try {
    const asked = ledger.recordAskEvent(taskId, {
      sessionId: resolvedSid ?? null,
      harness,
      cwd: work,
      prompt: text,
      source: "cli",
    });
    if (asked?.ok === false) console.error(`facet task ask: 台账未记录 task.ask（${asked.code ?? "unknown"}），回合照常发起`);
  } catch (err) {
    console.error(`facet task ask: 台账写入 task.ask 失败（${err?.message ?? err}），回合照常发起`);
  }

  // If chatExec is provided (for tests), use it; otherwise run facet chat
  if (chatExec) {
    await chatExec({ prompt: text, work, harness, model, resume: resolvedSid });
  } else {
    // 构造 facet chat --resume 调用（复用 tide 的 facetChatArgs，不复制逻辑）
    const { facetChatArgs } = await import("../../scripts/tide.mjs");
    const launch = facetChatArgs({ prompt: text, work, harness, model, resume: resolvedSid });
    try {
      const { execFileSync } = await import("node:child_process");
      execFileSync(launch.command, launch.args, { cwd: work, stdio: "inherit", timeout: 180_000 });
    } catch (err) {
      if (err?.code === "ETIMEDOUT" || /timed out/i.test(String(err?.message ?? ""))) {
        throw new Error(`回合超过 180s 未返回（worker 可能正忙/会话失效）——稍后重试`);
      }
      throw err;
    }
  }

  const result = { ok: true, taskId, action: "ask", sessionId: resolvedSid, work };
  if (json) console.log(JSON.stringify({ db: resolvedDb, ...result }));
  return result;
}

/** 取消任务：走 ledger.cancelTask（与 tide CLI cancel 同一路径） */
export async function taskCancel({ taskId, executorStop = null, json = false, dbPath = null } = {}) {
  if (!taskId) throw new Error("taskCancel requires taskId");
  const { ledger, dbPath: resolvedDb } = configureLedger(dbPath);

  const stopFn = executorStop ?? (async () => ({ ok: false, reason: "adapter_not_in_caller_process" }));
  const result = await ledger.cancelTask(taskId, { executorStop: stopFn });

  // Add action field for CLI consistency
  const out = { ...result, action: "cancel" };

  if (json) {
    console.log(JSON.stringify({ db: resolvedDb, ...out }));
    return out;
  }

  if (!result.ok) {
    console.error(`facet task cancel: ${result.error ?? result.code}`);
    return out;
  }

  if (result.noop) {
    console.log(`facet task: ${result.message}`);
    return out;
  }

  console.log(`facet task: task ${taskId} cancelled (status: ${result.task?.status ?? "cancelled"})`);
  if (result.claimClosed) console.log(`  claim closed: ${result.claim?.claimId ?? "N/A"}`);
  if (result.stopError) console.log(`  stop error: ${result.stopError}`);
  if (result.waveAutoClosed) console.log(`  wave ${result.waveId} 已自动关闭（最后一卡取消；记 task.wave_auto_closed）`);
  return out;
}

// ── 共享内部函数（导出供测试） ──

export const STATUS_MARK = Object.freeze({ done: "✓", blocked: "✗", failed: "✗", ready: "·", running: "⟳", offered: "○", claimed: "◐", leased: "◑" });
export function statusMark(s) { return STATUS_MARK[s] || "?"; }

export function latestGateEvent(events = []) {
  for (let i = (events?.length ?? 0) - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e?.kind === "task.requeue") return null;
    if (e?.kind === "task.gate" && e?.detail && typeof e.detail === "object") return e.detail;
  }
  return null;
}

export function gateView(task, events = null) {
  const gate = task?.gate ?? latestGateEvent(events ?? []);
  const verdict = typeof gate === "string" ? gate : (gate?.verdict ?? null);
  const missing = Array.isArray(gate?.missing) ? gate.missing.filter(Boolean) : [];
  const failed = (Array.isArray(gate?.checks) ? gate.checks : [])
    .filter((c) => c?.status === "fail")
    .map((c) => c.id)
    .filter(Boolean);
  return { verdict, missing, failed };
}
