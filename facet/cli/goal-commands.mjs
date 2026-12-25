// ── facet goal: goal-driven self-iteration command family (goal-loop/1) ──────
//
// User-facing control plane for a Facet-level Goal Loop. Tide is the first
// consumer/executor; this CLI only owns the durable goal contract, ranked
// evidence candidates, round transitions and stop decisions.
//
//   facet goal declare --file <goal.json>
//   facet goal add-candidate --goal <id> --file <candidate.json|array.json>
//   facet goal list [--space <name>] [--status active|paused|completed]
//   facet goal show --goal <id>
//   facet goal status --goal <id>
//   facet goal tick --goal <id>
//   facet goal event --goal <id> --type <local_attempt_failed|local_green|ci_red|ci_green|abandon|pause> [--note <text>]
//   facet goal pause --goal <id> [--note <text>]
//   facet goal resume --goal <id>
//   facet goal scan [--goal <id>] [--repo <dir>] [--blueprint <name>]
//                   [--domain <d>] [--change <id,id>] [--limit N] [--dry-run]
//   facet goal drive --goal <id> [--repo <dir>] [--scan] [--no-dispatch]
//                    [--no-ci] [--local-command <cmd>] [--ci-command <cmd>]
//                    [--space <name>] [--packs-dir <dir>] [--work-url <pg-url>]
//
// Output is one JSON object per line (`{ok:true,...}`); errors are structured
// on stderr; PG is required (shared 5432 instance, database `facet`).

import fs from "node:fs";
import path from "node:path";
import {
  addGoalCandidates,
  declareGoal,
  getGoalView,
  listGoalSummaries,
  pauseGoal,
  recordGoalEvent,
  resumeGoal,
  tickGoal,
} from "../../lib/goal-loop-controller.js";
import os from "node:os";
import { GoalLoopError, GOAL_ROUND_EVENT_TYPES } from "../../lib/goal-loop.js";
import { createGoalLoopStore } from "../../lib/goal-loop-store.js";
import { scanRepoGaps } from "../../lib/goal-loop-scanner.js";
import {
  driveGoal,
  resolveGoalWorkConfig,
} from "../../lib/goal-loop-work-adapter.js";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { createWorkEngine } from "../../packages/facet-kernel/src/work.js";

export const GOAL_USAGE = [
  "usage: facet goal <declare|add-candidate|list|show|status|tick|event|pause|resume|scan|drive> [options]",
  "",
  "  declare --file <goal.json>",
  "      声明 goal-loop/1 目标契约（目标、完成定义、非目标、预算、候选队列）。",
  "  add-candidate --goal <id> --file <candidate.json|json-array>",
  "      追加带证据的候选缺口；已完成的 goal 会自动恢复 active。",
  "  list [--space <name>] [--status active|paused|completed]",
  "  show --goal <id>         查看 goal 契约、全部 rounds、统计与下一步动作",
  "  status --goal <id>       紧凑状态（适合巡检/脚本）",
  "  tick --goal <id>         推进一拍：选最高分候选开 round，或给出暂停/完成决策",
  "  event --goal <id> --type <type> [--note <text>]",
  "      type = local_attempt_failed | local_green | ci_red | ci_green | abandon | pause",
  "      记录本地收敛/CI 反馈事件（CI 红会回到 local_converging，超过预算则暂停）。",
  "  pause --goal <id> [--note <text>]",
  "  resume --goal <id>",
  "  scan [--goal <id>] [--repo <dir>] [--blueprint <name>] [--domain <d>]",
  "       [--change <id,id>] [--limit N] [--dry-run] [--no-blueprints] [--no-changes]",
  "       从 product-blueprints 未覆盖故事 + 活跃 openspec/changes 未完成任务扫描带证据候选。",
  "       带 --goal 且非 --dry-run 时自动追加到 goal 候选队列（已存在的 id 去重跳过）。",
  "  drive --goal <id> [--repo <dir>] [--scan] [--blueprint] [--domain] [--change]",
  "        [--space <name>] [--project <id>] [--node <id>] [--role <r>] [--packs-dir <dir>]",
  "        [--local-command <cmd>] [--ci-command <cmd>] [--timeout-ms N]",
  "        [--work-url <postgres-url>] [--work-dir <dir>] [--work-backend <backend>]",
  "        [--no-dispatch] [--no-ci] [--max-steps N]",
  "        驱动一拍：可选先扫描加候选 → tick 开 round → 派生 work 任务并回填",
  "        独立本地/CI 验证事件；返回 actions 与最新 round/goal 状态。",
  "",
  "common options: --url <postgres-url>   覆盖 PG 目标（默认 FACET_GOAL_DATABASE_URL 或共享 TIDE_PG_* 的 facet 库）",
].join("\n");

const BOOLEAN_FLAGS = new Set([
  "json", "help", "scan", "dry-run", "no-dispatch", "no-ci", "no-blueprints", "no-changes",
]);

function parseGoalArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function readJsonFile(file, { code = "GOAL_FILE_INVALID" } = {}) {
  if (!file) throw Object.assign(new Error("缺少 --file <path>"), { code: "USAGE" });
  let text;
  try {
    text = file === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(file), "utf8");
  } catch (err) {
    throw new GoalLoopError(code, `读取 ${file} 失败：${err?.message || err}`, { file });
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new GoalLoopError(code, `${file} 不是合法 JSON：${err?.message || err}`, { file });
  }
}

function requireGoalId(flags) {
  const id = String(flags.goal ?? "").trim();
  if (!id) throw Object.assign(new Error("缺少 --goal <id>"), { code: "USAGE" });
  return id;
}

function outputJson(value, log) {
  log(JSON.stringify(value));
}

function parseIntFlag(raw, name, { min, max, fallback }) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw Object.assign(new Error(`--${name} 必须是 ${min}..${max} 的整数`), { code: "USAGE" });
  }
  return n;
}

function commaList(raw) {
  if (raw === undefined) return null;
  const list = String(raw).split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : null;
}

async function runGoalScan({ store, flags }) {
  const repoRoot = path.resolve(flags.repo ?? process.cwd());
  const limit = parseIntFlag(flags.limit, "limit", { min: 0, max: 200, fallback: 20 });
  let goalId = null;
  let excludeIds = [];
  if (flags.goal !== undefined) {
    goalId = requireGoalId(flags);
    const goal = await store.getGoal(goalId);
    if (!goal) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
    excludeIds = (goal.contract?.candidates ?? []).map((c) => c.id);
  }
  const scan = scanRepoGaps({
    repoRoot,
    blueprint: flags.blueprint ?? null,
    domain: flags.domain ?? null,
    includeChanges: commaList(flags.change),
    scanBlueprints: !flags["no-blueprints"],
    scanChanges: !flags["no-changes"],
    excludeIds,
    limit,
  });
  let added = 0;
  let goalStatus = null;
  const dryRun = Boolean(flags["dry-run"]);
  if (goalId && !dryRun && scan.candidates.length > 0) {
    const updated = await addGoalCandidates({ store, goalId, candidates: scan.candidates });
    added = scan.candidates.length;
    goalStatus = updated.goal?.status ?? null;
  }
  return {
    ...scan,
    ...(goalId ? { goalId } : {}),
    added,
    dryRun,
    ...(goalId ? { goalStatus } : {}),
  };
}

async function runGoalDrive({ store, flags }) {
  const goalId = requireGoalId(flags);
  const goal = await store.getGoal(goalId);
  if (!goal) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
  const repoRoot = path.resolve(flags.repo ?? process.cwd());
  const driveFlags = {};
  const mapping = [
    ["space", "space"], ["project", "project"], ["node", "node"], ["role", "role"],
    ["packs-dir", "packsDir"], ["local-command", "localCommand"], ["ci-command", "ciCommand"],
    ["timeout-ms", "timeoutMs"], ["repo", "repo"],
  ];
  for (const [from, to] of mapping) {
    if (flags[from] !== undefined) driveFlags[to] = flags[from];
  }
  // Resolve once up front so the work engine reads/declares in the same space.
  const config = resolveGoalWorkConfig({ goal, repoRoot, flags: driveFlags, env: process.env });
  const workUrl = flags["work-url"] ?? flags.store ?? process.env.FACET_WORK_STORE_URL ?? null;
  const backend = flags["work-backend"] ?? (workUrl ? "postgres" : (process.env.FACET_WORK_STORE_BACKEND || "auto"));
  const root = flags["work-root"] ?? process.env.FACET_ROOT ?? path.join(os.homedir(), ".facet");
  const workDir = flags["work-dir"] ?? path.join(root, "work");
  const workStore = createWorkStore({ dir: workDir, backend, url: workUrl });
  const workEngine = createWorkEngine({ store: workStore, space: config.space, holder: "facet-goal-drive" });
  try {
    const scan = Boolean(flags.scan);
    const scanOptions = {
      blueprint: flags.blueprint ?? null,
      domain: flags.domain ?? null,
      changes: commaList(flags.change),
      limit: parseIntFlag(flags["scan-limit"], "scan-limit", { min: 0, max: 200, fallback: 20 }),
      scanBlueprints: !flags["no-blueprints"],
      scanChanges: !flags["no-changes"],
    };
    const maxSteps = parseIntFlag(flags["max-steps"], "max-steps", { min: 1, max: 100, fallback: 12 });
    const result = await driveGoal({
      store,
      goalId,
      workEngine,
      repoRoot,
      flags: driveFlags,
      scan,
      scanOptions,
      dispatch: !flags["no-dispatch"],
      runCi: !flags["no-ci"],
      env: process.env,
      maxSteps,
    });
    return result;
  } finally {
    try { await workStore?.close?.(); } catch { /* best-effort close */ }
  }
}

// Best-effort Work Narrative projection after every goal mutation. A narrative
// failure must never break the control plane: it is reported as
// `narrative.error` and the command still succeeds.
async function syncGoalNarrativeBestEffort({ goalStore, goalId, env = process.env }) {
  try {
    const { createWorkNarrativeStore, resolveWorkNarrativePgUrl } = await import("../../lib/work-narrative-store.js");
    const { projectGoalNarrative } = await import("../../lib/work-narrative-projectors.js");
    const { createNarrativeTopicSink } = await import("../../lib/work-narrative-topic.js");
    if (!resolveWorkNarrativePgUrl({ env })) return null;
    const narrativeStore = createWorkNarrativeStore({ env });
    try {
      const dbHint = `${env.FACET_GOAL_DATABASE_URL || ""} ${env.FACET_NARRATIVE_DATABASE_URL || ""}`;
      const testDb = Boolean(env.NODE_TEST_CONTEXT) || /facet_goal_test|facet_narrative_test/i.test(dbHint);
      let sink = null;
      if (!testDb && env.FACET_NARRATIVE_TOPIC_SYNC !== "0") {
        try {
          sink = createNarrativeTopicSink({ env });
        } catch (err) {
          return { narrativeId: `goal:${goalId}`, topic: { ok: false, error: String(err?.message ?? err) } };
        }
      }
      const res = await projectGoalNarrative({
        narrativeStore,
        goalStore,
        goalId,
        sink,
        syncTopic: Boolean(sink),
      });
      return {
        narrativeId: res.narrativeId,
        eventsAdded: res.eventsAdded,
        ...(res.topic ? { topic: res.topic } : {}),
      };
    } finally {
      await narrativeStore.close?.();
    }
  } catch (err) {
    return { error: String(err?.message ?? err) };
  }
}

function formatError(err) {
  if (err instanceof GoalLoopError || err?.code) {
    return {
      ok: false,
      error: {
        code: err.code || "GOAL_LOOP_ERROR",
        message: err.message || String(err),
        ...(err.details ? { details: err.details } : {}),
        ...(err.gates ? { gates: err.gates } : {}),
      },
    };
  }
  return { ok: false, error: { code: "GOAL_LOOP_ERROR", message: err?.message || String(err) } };
}

export async function goalMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseGoalArgs(argv);
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    log(GOAL_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowedCmds = new Set(["declare", "add-candidate", "list", "show", "status", "tick", "event", "pause", "resume", "scan", "drive"]);
  if (!allowedCmds.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "USAGE" }))));
    return 2;
  }

  let store = deps.store ?? null;
  let ownsStore = false;
  try {
    if (!store) {
      store = createGoalLoopStore({ url: flags.url ?? null, env: process.env });
      ownsStore = true;
    }
    let result;
    if (cmd === "declare") {
      const contract = readJsonFile(flags.file, { code: "GOAL_FILE_INVALID" });
      result = await declareGoal({ store, contract });
    } else if (cmd === "add-candidate") {
      const goalId = requireGoalId(flags);
      const file = readJsonFile(flags.file, { code: "GOAL_CANDIDATE_FILE_INVALID" });
      const candidates = Array.isArray(file) ? file : file?.candidates !== undefined && !file?.id ? file.candidates : file;
      result = await addGoalCandidates({ store, goalId, candidates });
    } else if (cmd === "list") {
      const goals = await listGoalSummaries({ store, space: flags.space ?? null, status: flags.status ?? null });
      result = { goals, count: goals.length };
    } else if (cmd === "show") {
      result = await getGoalView({ store, goalId: requireGoalId(flags) });
    } else if (cmd === "status") {
      const view = await getGoalView({ store, goalId: requireGoalId(flags) });
      result = {
        goalId: view.goal.goalId,
        space: view.goal.space,
        status: view.goal.status,
        pauseReason: view.goal.pauseReason,
        updatedAt: view.goal.updatedAt,
        stats: view.stats,
        nextAction: {
          action: view.nextAction.action,
          ...(view.nextAction.reason ? { reason: view.nextAction.reason } : {}),
          ...(view.nextAction.candidate ? { candidateId: view.nextAction.candidate.id } : {}),
          ...(view.nextAction.round ? { roundId: view.nextAction.round.roundId } : {}),
        },
        decision: view.goal.decision ?? null,
      };
    } else if (cmd === "tick") {
      result = await tickGoal({ store, goalId: requireGoalId(flags) });
    } else if (cmd === "event") {
      const goalId = requireGoalId(flags);
      const type = String(flags.type ?? "").trim();
      if (!GOAL_ROUND_EVENT_TYPES.includes(type)) {
        throw Object.assign(new Error(`--type 必须是 ${GOAL_ROUND_EVENT_TYPES.join("|")}`), { code: "USAGE" });
      }
      const event = { type, ...(flags.note ? { note: String(flags.note) } : {}), ...(flags.reason ? { reason: String(flags.reason) } : {}) };
      result = await recordGoalEvent({ store, goalId, event });
    } else if (cmd === "pause") {
      result = await pauseGoal({ store, goalId: requireGoalId(flags), note: flags.note ?? null, reason: flags.reason ?? null });
    } else if (cmd === "resume") {
      result = await resumeGoal({ store, goalId: requireGoalId(flags) });
    } else if (cmd === "scan") {
      result = await runGoalScan({ store, flags });
    } else if (cmd === "drive") {
      result = await runGoalDrive({ store, flags });
    }
    // Goal Loop 是持续工作叙事的权威源之一：每次控制面写操作后自动投影
    // （稳定 eventId 幂等；叙事失败不阻塞控制面，只标注在结果里）。
    const narrativeCmds = new Set(["declare", "add-candidate", "tick", "event", "pause", "resume", "drive"]);
    if (deps.syncNarrative !== false && (narrativeCmds.has(cmd) || (cmd === "scan" && flags.goal))) {
      const goalIdForNarrative = flags.goal ?? result?.goal?.goalId ?? result?.goalId ?? null;
      if (goalIdForNarrative) {
        const narrative = await syncGoalNarrativeBestEffort({ goalStore: store, goalId: goalIdForNarrative, env: process.env });
        if (narrative) result = { ...result, narrative };
      }
    }
    outputJson({ ok: true, ...result }, log);
    return 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    if (ownsStore && store) {
      try {
        await store.close?.();
      } catch { /* best-effort close */ }
    }
  }
}