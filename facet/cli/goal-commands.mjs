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
import { GoalLoopError, GOAL_ROUND_EVENT_TYPES } from "../../lib/goal-loop.js";
import { createGoalLoopStore } from "../../lib/goal-loop-store.js";

export const GOAL_USAGE = [
  "usage: facet goal <declare|add-candidate|list|show|status|tick|event|pause|resume> [options]",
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
  "",
  "common options: --url <postgres-url>   覆盖 PG 目标（默认 FACET_GOAL_DATABASE_URL 或共享 TIDE_PG_* 的 facet 库）",
].join("\n");

const BOOLEAN_FLAGS = new Set(["json", "help"]);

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
  const allowedCmds = new Set(["declare", "add-candidate", "list", "show", "status", "tick", "event", "pause", "resume"]);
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