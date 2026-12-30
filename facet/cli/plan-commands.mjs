// facet plan CLI: propose / list / show / validate / apply / status / run
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  validateExecutionPlan,
  summarizeExecutionPlan,
  planSchedule,
  derivePlanState,
} from "../../lib/execution-plan.js";
import {
  normalizePlanGoalInput,
  planExecutionWithAI,
  buildPlannerPrompt,
} from "../../lib/execution-plan-planner.js";
import {
  readExecutionPlanRecord,
  listExecutionPlanRecords,
  saveExecutionPlan,
  updateExecutionPlanApplied,
  executionPlanStorePath,
} from "../../lib/execution-plan-store.js";
import { resolveSprintCapacityLimit } from "../../lib/tide-concurrency.js";

const BOOLEAN_FLAGS = new Set(["json", "help", "dry-run", "no-save", "force"]);

const USAGE = [
  "facet plan propose --file goal.json --repo . --harness doubao --model m --attempts 1 --out plan.json --dry-run",
  "facet plan list",
  "facet plan show --id planId",
  "facet plan validate --file plan.json",
  "facet plan apply --id planId --target tide|work [--space content] [--workspace /abs/dir] --repo . --base sha --branch b --wave id --fleet id --db sqlite --capacity 1..TIDE_SLOT_TARGET",
  "facet plan status --id planId --db sqlite",
  "facet plan run --file goal.json --repo . --harness doubao --out plan.json",
];

function parsePlanArgs(argv) {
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
        throw Object.assign(new Error("missing value for --" + name), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function readJsonFile(file, { code = "PLAN_FILE_INVALID" } = {}) {
  if (!file) throw Object.assign(new Error("missing --file path"), { code: "USAGE" });
  let text;
  try {
    text = file === "-" ? fs.readFileSync(0, "utf8") : fs.readFileSync(path.resolve(file), "utf8");
  } catch (e) {
    throw Object.assign(new Error("cannot read file " + file + ": " + (e?.message || e)), { code });
  }
  try {
    return JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error("invalid JSON in " + file + ": " + (e?.message || e)), { code });
  }
}

function outputJson(value, log) {
  log(JSON.stringify(value));
}

function intFlag(raw, name, { min, max, fallback }) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw Object.assign(new Error("--" + name + " must be integer in " + min + ".." + max), { code: "USAGE" });
  }
  return n;
}

function formatError(err) {
  const base = {
    ok: false,
    error: {
      code: err?.code ?? "PLAN_ERROR",
      message: err?.message ?? String(err),
    },
  };
  if (err?.errors?.length) base.error.errors = err.errors;
  if (err?.details) base.error.details = err.details;
  return base;
}

function tryGit(repo, args) {
  try {
    const out = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8", timeout: 8000 });
    if (out.status !== 0) return null;
    return String(out.stdout ?? "").trim() || null;
  } catch {
    return null;
  }
}

export function collectRepoFacts(repo, goal = null) {
  const abs = path.resolve(repo);
  const recent = tryGit(abs, ["log", "-3", "--oneline"]);
  return {
    path: abs,
    head: tryGit(abs, ["rev-parse", "--short", "HEAD"]),
    branch: tryGit(abs, ["branch", "--show-current"]),
    recentCommits: recent ? recent.split(/\r?\n/).filter(Boolean) : [],
    goalFiles: Array.isArray(goal?.files) ? goal.files.slice(0, 40) : [],
    constraints: Array.isArray(goal?.constraints) ? goal.constraints.slice(0, 12) : [],
  };
}

function facetChatRunner({ repo, harness, model, timeoutMs, facetScript }) {
  return (prompt) => {
    const args = [facetScript, "chat", "--harness", harness, "--mode", "solo", "--json", "--work", repo, "--prompt", prompt];
    if (model) args.splice(2, 0, "--model", model);
    const out = spawnSync(process.execPath, args, {
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    });
    if (out.error) throw Object.assign(new Error("facet chat failed to start: " + out.error.message), { code: "PLANNER_RUNNER_FAILED" });
    if (out.status !== 0) {
      const detail = ((out.stderr || "") + "\n" + (out.stdout || "")).trim().slice(-600);
      throw Object.assign(new Error("facet chat exit " + out.status + ": " + detail), { code: "PLANNER_RUNNER_FAILED" });
    }
    const lines = String(out.stdout ?? "").trim().split(/\r?\n/).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      try {
        const payload = JSON.parse(lines[i]);
        if (payload && typeof payload === "object") {
          if (payload.ok === false) {
            throw Object.assign(new Error("facet chat returned failure: " + JSON.stringify(payload).slice(0, 400)), { code: "PLANNER_RUNNER_FAILED" });
          }
          if (typeof payload.text === "string") return payload.text;
          if (typeof payload.output === "string") return payload.output;
        }
      } catch (e) {
        if (e?.code === "PLANNER_RUNNER_FAILED") throw e;
      }
    }
    throw Object.assign(new Error("facet chat output has no JSON result: " + String(out.stdout ?? "").slice(-300)), { code: "PLANNER_RUNNER_FAILED" });
  };
}

function configureLedger(flags) {
  const dbPath = flags.db ? path.resolve(flags.db) : path.join(os.homedir(), ".facet", "tide.db");
  return import("../../lib/wave-ledger.js").then((mod) => {
    mod.configureWaveLedgerDb(dbPath, { explicit: Boolean(flags.db) });
    return mod;
  });
}

async function runPropose({ flags, deps }) {
  const raw = readJsonFile(flags.file, { code: "GOAL_FILE_INVALID" });
  const normalized = normalizePlanGoalInput(raw);
  if (!normalized.ok) {
    throw Object.assign(new Error("invalid goal input: " + normalized.errors.map((e) => e.message).join("; ")), {
      code: "GOAL_INPUT_INVALID",
      errors: normalized.errors,
    });
  }
  const goal = normalized.goal;
  const repo = path.resolve(flags.repo ?? goal.repo ?? process.cwd());
  const repoFacts = collectRepoFacts(repo, goal);
  const attempts = intFlag(flags.attempts, "attempts", { min: 1, max: 3, fallback: 1 });
  if (flags["dry-run"]) {
    return {
      ok: true,
      dryRun: true,
      goal,
      repoFacts,
      prompt: buildPlannerPrompt({ goal, repoFacts }),
    };
  }
  const facetScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "facet.js");
  const harness = flags.harness ?? process.env.FACET_PLAN_HARNESS ?? "doubao";
  const timeoutMs = intFlag(flags["timeout-ms"], "timeout-ms", { min: 5000, max: 900000, fallback: 240000 });
  const runner = deps.runner ?? facetChatRunner({
    repo,
    harness,
    model: flags.model ?? null,
    timeoutMs,
    facetScript,
  });
  const result = await planExecutionWithAI({
    goal,
    repoFacts,
    runner,
    maxAttempts: attempts,
    cwd: repo,
  });
  if (!result.ok) {
    return {
      ok: false,
      error: {
        code: result.code ?? "PLAN_PROPOSE_FAILED",
        message: result.code === "PLAN_INVALID" ? "AI plan failed validation" : "planner failed",
        errors: result.errors ?? [],
      },
      attempts: result.attempts,
    };
  }
  let record = null;
  let saved = false;
  let planPath = null;
  if (!flags["no-save"]) {
    record = saveExecutionPlan(result.plan, { dir: deps.dir ?? null });
    saved = true;
    planPath = executionPlanStorePath(result.plan.planId, { dir: deps.dir ?? null });
  }
  if (flags.out) {
    fs.writeFileSync(path.resolve(flags.out), JSON.stringify(result.plan, null, 2) + "\n", "utf8");
  }
  return {
    ok: true,
    planId: result.plan.planId,
    attempts: result.attempts,
    saved,
    ...(planPath ? { planPath } : {}),
    ...(flags.out ? { out: path.resolve(flags.out) } : {}),
    plan: result.plan,
    summary: result.summary,
    schedule: planSchedule(result.plan),
    ...(record ? { createdAt: record.createdAt, updatedAt: record.updatedAt } : {}),
  };
}

async function runShow({ flags, deps }) {
  const id = String(flags.id ?? "").trim();
  if (!id) throw Object.assign(new Error("missing --id planId"), { code: "USAGE" });
  const record = readExecutionPlanRecord(id, { dir: deps.dir ?? null });
  if (!record) throw Object.assign(new Error("execution plan not found: " + id), { code: "PLAN_NOT_FOUND" });
  return {
    ok: true,
    planId: id,
    plan: record.plan,
    summary: summarizeExecutionPlan(record.plan),
    schedule: planSchedule(record.plan),
    applied: record.applied ?? null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

async function runApply({ flags, deps }) {
  const id = String(flags.id ?? "").trim();
  if (!id) throw Object.assign(new Error("missing --id planId"), { code: "USAGE" });
  const target = String(flags.target ?? "tide").trim().toLowerCase();
  if (target !== "tide" && target !== "work") {
    throw Object.assign(new Error("--target must be 'work' or 'tide' (got '" + flags.target + "')"), { code: "USAGE" });
  }
  const record = readExecutionPlanRecord(id, { dir: deps.dir ?? null });
  if (!record) throw Object.assign(new Error("execution plan not found: " + id), { code: "PLAN_NOT_FOUND" });
  if (record.applied && !flags.force) {
    const where = record.applied.target === "work"
      ? "work space '" + record.applied.space + "'"
      : "wave " + record.applied.waveId;
    return {
      ok: false,
      error: {
        code: "PLAN_ALREADY_APPLIED",
        message: "plan already materialized into " + where + "; pass --force to rematerialize",
        applied: record.applied,
      },
    };
  }
  if (target === "work") {
    // Non-code plans (content, video, ops): materialize the same wave graph
    // into run cards in the work ledger. No repo, no base sha, no Tide change.
    const explicitSpace = (typeof flags.space === "string" && flags.space.trim())
      || ((deps.env ?? process.env).FACET_WORK_SPACE ?? "").trim();
    const space = explicitSpace || "content";
    const { materializePlanRecordToWork } = await import("./work-commands.mjs");
    const result = await materializePlanRecordToWork(record, { flags, deps, space });
    const applied = {
      target: "work",
      space,
      planId: id,
      at: result.at,
      cards: result.cards,
      created: result.created?.length ?? 0,
      ...(result.mergeId ? { mergeId: result.mergeId } : {}),
    };
    const updated = updateExecutionPlanApplied(id, applied, { dir: deps.dir ?? null });
    return {
      ok: true,
      planId: id,
      target: "work",
      applied,
      space,
      created: result.created ?? [],
      skipped: result.skipped ?? [],
      updatedAt: updated.updatedAt,
    };
  }
  const plan = record.plan;
  const repo = path.resolve(flags.repo ?? plan.repo ?? process.cwd());
  const baseSha = flags.base ?? tryGit(repo, ["rev-parse", "HEAD"]);
  const branch = flags.branch ?? tryGit(repo, ["branch", "--show-current"]) ?? ("plan/" + plan.planId);
  if (!baseSha) throw Object.assign(new Error("cannot resolve base commit in " + repo + "; pass --base"), { code: "PLAN_APPLY_ARGS_INVALID" });
  const waveId = flags.wave ?? null;
  const fleetId = flags.fleet ?? ("plan-" + plan.planId);
  const capacityLimit = resolveSprintCapacityLimit(deps.env ?? process.env);
  const capacity = intFlag(flags.capacity, "capacity", { min: 1, max: capacityLimit, fallback: Math.min(capacityLimit, Number(plan.budget?.maxConcurrent) || 1) });
  const ledger = await configureLedger(flags);
  const { materializeExecutionPlan, buildPlanChangeRowInput } = await import("../../server/execution-plan-tide.js");
  const pgBackend = ledger.ledgerUsesPg?.() === true;
  let changeRow = null;
  let createdChange = false;
  if (pgBackend) {
    const changes = await import("../../lib/tide-change-store.js");
    await changes.ensureChangesTable();
    const existing = await changes.getChange(plan.planId);
    if (existing && (existing.phase === "archived" || existing.phase === "cancelled")) {
      throw Object.assign(
        new Error(`Tide change ${plan.planId} 处于终态 ${existing.phase}，不能重新 apply；请生成新 planId 的计划`),
        { code: "PLAN_CHANGE_TERMINAL", changeId: plan.planId, phase: existing.phase },
      );
    }
    if (existing) {
      changeRow = existing;
    } else {
      changeRow = await changes.createChange(buildPlanChangeRowInput(plan));
      createdChange = true;
    }
  }
  let result;
  try {
    result = materializeExecutionPlan(plan, {
      repo, baseSha, branch, waveId, fleetId, capacity,
      runCwd: repo,
    });
  } catch (e) {
    if (pgBackend && createdChange && changeRow) {
      try {
        const changes = await import("../../lib/tide-change-store.js");
        await changes.setChangePhase(plan.planId, "cancelled");
      } catch { /* best-effort rollback; the original error is the one to report */ }
    }
    throw e;
  }
  const updated = updateExecutionPlanApplied(id, result.applied, { dir: deps.dir ?? null });
  return {
    ok: true,
    planId: id,
    applied: result.applied,
    updatedAt: updated.updatedAt,
    ledgerBackend: pgBackend ? "pg" : "sqlite",
    ...(changeRow ? { tideChange: { changeId: changeRow.change_id, phase: changeRow.phase } } : {}),
  };
}

async function runRun({ flags, deps }) {
  // run = propose（强制落库）+ apply：不落库就无法物化，直接按用法错误拒绝。
  if (flags["no-save"]) {
    throw Object.assign(new Error("facet plan run requires a saved plan; --no-save is not supported"), { code: "USAGE" });
  }
  // apply 侧的 --capacity 先校验：用法错误不该先花一次 AI 规划并把计划落库。
  if (flags.capacity !== undefined) {
    intFlag(flags.capacity, "capacity", { min: 1, max: resolveSprintCapacityLimit(deps.env ?? process.env), fallback: 1 });
  }
  const proposed = await runPropose({ flags, deps });
  if (proposed.ok === false) return proposed;
  if (flags["dry-run"]) return proposed;
  const planId = proposed.planId;
  if (!planId) {
    throw Object.assign(new Error("facet plan run: propose completed without a planId"), {
      code: "PLAN_PROPOSE_FAILED",
    });
  }
  const applyResult = await runApply({ flags: { ...flags, id: planId }, deps });
  if (applyResult.ok === false) {
    return {
      ok: false,
      planId,
      summary: proposed.summary,
      error: applyResult.error,
    };
  }
  return {
    ok: true,
    planId,
    applied: applyResult.applied,
    summary: proposed.summary,
    saved: proposed.saved,
    ...(proposed.planPath ? { planPath: proposed.planPath } : {}),
    ...(proposed.out ? { out: proposed.out } : {}),
    updatedAt: applyResult.updatedAt,
    ledgerBackend: applyResult.ledgerBackend,
    ...(applyResult.tideChange ? { tideChange: applyResult.tideChange } : {}),
  };
}

async function runStatus({ flags, deps }) {
  const id = String(flags.id ?? "").trim();
  if (!id) throw Object.assign(new Error("missing --id planId"), { code: "USAGE" });
  const record = readExecutionPlanRecord(id, { dir: deps.dir ?? null });
  if (!record) throw Object.assign(new Error("execution plan not found: " + id), { code: "PLAN_NOT_FOUND" });
  const plan = record.plan;
  let observations = {};
  let taskRows = [];
  let ledgerNote = null;
  let workTasks = null;
  if (record.applied?.target === "work") {
    try {
      const { readPlanWorkStatus } = await import("./work-commands.mjs");
      const snap = await readPlanWorkStatus(plan, { flags, deps, space: record.applied.space ?? null });
      observations = snap.observations;
      workTasks = snap.tasks;
    } catch (e) {
      ledgerNote = "failed to read work ledger: " + (e?.message || e);
    }
  } else if (record.applied?.waveId) {
    try {
      const ledger = await configureLedger(flags);
      const waveId = flags.wave ?? record.applied.waveId;
      // Tide 每次 dispatch 会把卡片 reclaim 到新的 run wave（行被删除并在新 wave 重建），
      // 所以计划状态不能只看 apply 时的初始 wave；按 changeId 跨波读取并按 taskId 取最新行。
      const rowsRaw = typeof ledger.listTaskLedgerByChange === "function"
        ? ledger.listTaskLedgerByChange(id)
        : ledger.listTaskLedger(waveId);
      const latest = new Map();
      for (const row of rowsRaw) {
        if (row?.taskId && !latest.has(row.taskId)) latest.set(row.taskId, row);
      }
      const rows = [...latest.values()];
      const { planCardObservations } = await import("../../server/execution-plan-tide.js");
      observations = planCardObservations(plan, rows);
      taskRows = rows;
    } catch (e) {
      ledgerNote = "failed to read Tide ledger: " + (e?.message || e);
    }
  }
  const state = derivePlanState(plan, observations);
  return {
    ok: true,
    planId: id,
    applied: record.applied ?? null,
    summary: summarizeExecutionPlan(plan),
    schedule: planSchedule(plan),
    state,
    ...(taskRows.length ? {
      tasks: taskRows.map((t) => ({ taskId: t.taskId, kind: t.kind, status: t.status, needs: t.needs ?? [] })),
    } : {}),
    ...(workTasks ? { target: "work", space: record.applied.space ?? null, workTasks } : {}),
    ...(ledgerNote ? { ledgerNote } : {}),
  };
}

export async function planMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  try {
    const { flags, positional } = parsePlanArgs(argv);
    const cmd = String(positional[0] ?? (flags.help ? "help" : "")).trim();
    if (!cmd || cmd === "help" || flags.help) {
      outputJson({ ok: true, usage: USAGE }, log);
      return 0;
    }
    if (positional.length > 1) {
      throw Object.assign(new Error("unexpected positional arguments for plan " + cmd), { code: "USAGE" });
    }
    if (cmd === "validate") {
      const raw = readJsonFile(flags.file, { code: "PLAN_FILE_INVALID" });
      const v = validateExecutionPlan(raw);
      outputJson({
        ok: v.ok,
        valid: v.ok,
        errors: v.errors,
        ...(v.plan ? { planId: v.plan.planId, summary: summarizeExecutionPlan(v.plan), plan: v.plan } : {}),
      }, log);
      return v.ok ? 0 : 1;
    }
    if (cmd === "list") {
      const records = listExecutionPlanRecords({ dir: deps.dir ?? null });
      const plans = records.map((r) => ({
        ...summarizeExecutionPlan(r.plan),
        applied: r.applied
          ? {
              target: r.applied.target ?? "tide",
              ...(r.applied.waveId ? { waveId: r.applied.waveId } : {}),
              ...(r.applied.space ? { space: r.applied.space } : {}),
              appliedAt: r.applied.appliedAt ?? r.applied.at ?? null,
            }
          : null,
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      }));
      outputJson({ ok: true, plans, count: plans.length }, log);
      return 0;
    }
    let result;
    if (cmd === "propose") result = await runPropose({ flags, deps });
    else if (cmd === "show") result = await runShow({ flags, deps });
    else if (cmd === "apply") result = await runApply({ flags, deps });
    else if (cmd === "run") result = await runRun({ flags, deps });
    else if (cmd === "status") result = await runStatus({ flags, deps });
    else throw Object.assign(new Error("unknown plan subcommand: " + cmd), { code: "USAGE" });
    outputJson(result, log);
    return result.ok === false ? 1 : 0;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  }
}

export default planMain;