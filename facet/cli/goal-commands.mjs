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
//   facet goal continue --goal <id> --harness <lane> [--wait|--watch] [--force]
//   facet goal continue --all --due-only --harness <lane>
//
// Output is one JSON object per line (`{ok:true,...}`); errors are structured
// on stderr; PG is required (shared 5432 instance, database `facet`).

import fs from "node:fs";
import path from "node:path";
import {
  addGoalCandidates,
  archiveGoal,
  declareGoal,
  getGoalView,
  listGoalSummaries,
  pauseGoal,
  recordGoalEvent,
  resumeGoal,
  tickGoal,
} from "../../lib/goal-loop-controller.js";
import os from "node:os";
import { GoalLoopError, GOAL_ROUND_EVENT_TYPES, openRoundOf } from "../../lib/goal-loop.js";
import { createGoalLoopStore, describeGoalLedger, resolveGoalLoopPgLedger } from "../../lib/goal-loop-store.js";
import { scanRepoGaps } from "../../lib/goal-loop-scanner.js";
import { loadArtifactGate, summarizeArtifactGate } from "../../lib/goal-loop-artifacts.js";
import { createArtifactLedgerStore } from "../../lib/artifact-ledger-store.js";
import {
  driveGoal,
  harnessWaitInfo,
  resolveGoalWorkConfig,
} from "../../lib/goal-loop-work-adapter.js";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { createWorkEngine, createSessionHarnessExecutor } from "../../packages/facet-kernel/src/work.js";
import { detectWorkHarnessAvailability, openWorkHarnessSession } from "./work-session.mjs";
import { facetHarnessName } from "../../lib/harness-alias.js";

export const GOAL_USAGE = [
  "usage: facet goal <declare|add-candidate|list|show|status|tick|event|pause|resume|archive|scan|drive|continue|quarantine> [options]",
  "",
  "  declare --file <goal.json>",
  "      声明 goal-loop/1 目标契约（目标、完成定义、非目标、预算、候选队列）。",
  "  add-candidate --goal <id> --file <candidate.json|json-array>",
  "      追加带证据的候选缺口；已完成的 goal 会自动恢复 active。",
  "  list [--space <name>] [--status active|paused|completed|archived] [--all]",
  "  show --goal <id>         查看 goal 契约、全部 rounds、统计与下一步动作",
  "  status --goal <id>       紧凑状态（适合巡检/脚本）",
  "  tick --goal <id>         推进一拍：选最高分候选开 round，或给出暂停/完成决策",
  "  event --goal <id> --type <type> [--note <text>]",
  "      type = local_attempt_failed | local_green | ci_red | ci_green | harness_blocked | agent_blocked | abandon | pause",
  "      记录本地收敛/CI 反馈事件（CI 红会回到 local_converging，超过预算则暂停）。",
  "  pause --goal <id> [--note <text>]",
  "  resume --goal <id>",
  "  archive --goal <id> [--note <text>] [--reason <text>]",
  "      把已暂停/已完成的目标退役为 archived（保留全部 rounds 与事件可查，默认不再出现在 list 里）。",
  "  quarantine --node <id> --seconds <n> [--reason <text>] | --list | --node <id> --clear",
  "      把一台节点临时移出调度（缺省 600s）；--list 查当前隔离中的节点，--clear 立刻放回。",
  "  scan [--goal <id>] [--repo <dir>] [--blueprint <name>] [--domain <d>]",
  "       [--change <id,id>] [--limit N] [--dry-run] [--no-blueprints] [--no-changes]",
  "       [--no-artifacts] [--artifact-tenant <id>]",
  "       从 product-blueprints 未覆盖故事 + 活跃 openspec/changes 未完成任务扫描带证据候选。",
  "       带 --goal 且非 --dry-run 时自动追加到 goal 候选队列（已存在的 id 去重跳过）；",
  "       目标声明 artifacts 时同时扫描 Artifact Ledger 缺口（待评审/发布为等待态，不算候选）。",
  "  drive --goal <id> [--repo <dir>] [--scan] [--blueprint] [--domain] [--change]",
  "        [--space <name>] [--project <id>] [--node <id>] [--domain <id>] [--role <r>] [--packs-dir <dir>]",
  "        [--artifact-tenant <id>] [--local-command <cmd>] [--ci-command <cmd>] [--timeout-ms N]",
  "        [--work-url <postgres-url>] [--work-dir <dir>] [--work-backend <backend>]",
  "        [--no-dispatch] [--no-ci] [--max-steps N] [--harness <lane>]",
  "        [--auto-continue] [--harness-cooldown-ms N] [--harness-max-waits N]",
  "        [--harness-retry-max-attempts N] [--harness-retry-base-ms N] [--harness-retry-max-delay-ms N]",
  "        驱动一拍：可选先扫描加候选 → tick 开 round → 派生 work 任务并回填",
  "        独立本地/CI 验证事件；声明 artifacts 时自动登记产出物并执行 artifact 门禁。",
  "        artifacts 未达到要求状态不会停机完成；评审/新鲜度缺口会自动转成下一轮候选。",
  "        --harness <lane> 时直连 ACP 持久会话执行 work 卡；额度/限流/基础设施中断",
  "        记 harness_blocked，不消耗 localAttempts，重试仍复用同一 goal:<goalId> 会话。",
  "        --auto-continue 在 harness_blocked 后按冷却时间自动续跑（同一进程内，受 --harness-max-waits 限制）。",
  "  continue --goal <id> [--harness <lane>] [--repo <dir>] [--packs-dir <dir>]",
  "           [--wait] [--watch] [--force] [--continue-max-waits N] [--continue-backoff-max-ms N]",
  "           [--continue-max-duration-ms N] [--space <name>] [--work-url <pg-url>]",
  "       显式续跑 harness_blocked 等待中的 goal：默认在冷却到点后尝试一次；未到点返回 not_due。",
  "       --wait 等待当前冷却到点后尝试一次；--watch 持续等待，按指数退避重试直到完成/暂停/",
  "       retryable=false 或达到 --continue-max-waits/--continue-max-duration-ms（默认不设上限）。",
  "       --force 忽略冷却与 retryable=false 立即尝试。重试复用同一 goal:<goalId> 持久会话，",
  "       不消耗 localAttempts。drive 已把 repo/harness/packsDir 等写入 round.execution.driveContext，",
  "       因此省略 --harness/--repo 等时自动复用该上下文。同一 goal 用 PG advisory lock 串行化，",
  "       另一个进程正在续跑时返回 action=busy（不启动 ACP）。",
  "  continue --all [--due-only] [--watch] [--harness <lane>] [--space <name>]",
  "           [--poll-ms N] [--watch-cycles N] [--progress]",
  "       巡检所有 active 且处于 harness_blocked 的 goal；--due-only 只续跑到点的目标，",
  "       适合 cron/launchd/Tide 定时调用（幂等；到点后即使原进程已退出也会被拉起续跑）。",
  "       --all --watch 常驻巡守：按目标分别读取 driveContext、到点续跑并做指数退避；",
  "       --poll-ms 控制扫描间隔（默认 60000），--watch-cycles 限制扫描轮数（默认无限），",
  "       --progress 每轮输出一行 JSON 进度日志；常驻模式默认跑到达成或进程被终止。",
  "       单个目标续跑报错会隔离为 action=error 并按退避重试，不会拖垮整个巡守；退避指数",
  "       会参考已持久化的 harnessRetries，重启后不会把长时间等待重置回最短冷却。",
  "",
  "common options: --url <postgres-url>   覆盖 PG 目标（默认 FACET_GOAL_DATABASE_URL 或共享 TIDE_PG_* 的 facet 库）",
].join("\n");

const BOOLEAN_FLAGS = new Set([
  "json", "help", "scan", "dry-run", "no-dispatch", "no-ci", "no-blueprints", "no-changes", "no-artifacts",
  "auto-continue", "watch", "wait", "all", "due-only", "force", "progress",
  "list", "clear",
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
  let goal = null;
  let excludeIds = [];
  if (flags.goal !== undefined) {
    goalId = requireGoalId(flags);
    goal = await store.getGoal(goalId);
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
  let candidates = [...scan.candidates];
  let artifactGate = null;
  if (goal && (goal.contract?.artifacts?.length ?? 0) > 0 && !flags["no-artifacts"]) {
    let artifactStore = null;
    try {
      artifactStore = createArtifactLedgerStore({ env: process.env });
      artifactGate = await loadArtifactGate({
        goal,
        artifactStore,
        tenantId: flags["artifact-tenant"] ?? process.env.FACET_ARTIFACT_TENANT_ID ?? "default",
        baseDir: repoRoot,
      });
      const seen = new Set([...excludeIds, ...candidates.map((c) => c.id)]);
      for (const gap of artifactGate.gaps) {
        if (!gap || seen.has(gap.id)) continue;
        seen.add(gap.id);
        candidates.push(gap);
      }
      candidates = candidates.slice(0, limit === 0 ? candidates.length : limit);
    } finally {
      try {
        await artifactStore?.close?.();
      } catch {
        /* best-effort */
      }
    }
  }
  let added = 0;
  let goalStatus = null;
  const dryRun = Boolean(flags["dry-run"]);
  if (goalId && !dryRun && candidates.length > 0) {
    const updated = await addGoalCandidates({
      store,
      goalId,
      candidates,
      artifactStore: null,
      artifactTenant: flags["artifact-tenant"] ?? process.env.FACET_ARTIFACT_TENANT_ID ?? "default",
      baseDir: repoRoot,
    });
    added = candidates.length;
    goalStatus = updated.goal?.status ?? null;
  }
  return {
    ...scan,
    candidates,
    stats: {
      ...scan.stats,
      ...(artifactGate ? { artifactGaps: artifactGate.gaps.length, artifactsSatisfied: artifactGate.satisfied, artifactsDeclared: artifactGate.declared } : {}),
      returned: candidates.length,
    },
    ...(artifactGate ? { artifactGate: { ...summarizeArtifactGate(artifactGate), requirements: artifactGate.requirements } } : {}),
    ...(goalId ? { goalId } : {}),
    added,
    dryRun,
    ...(goalId ? { goalStatus } : {}),
  };
}

const GOAL_CONTINUE_SCHEMA = "goal-continue/1";
const GOAL_CONTINUE_LOCK_PREFIX = "goal-continue:";
const DEFAULT_CONTINUE_BACKOFF_MAX_MS = 30 * 60 * 1000;
const CONTINUE_FLAG_MAPPING = [
  ["space", "space"], ["project", "project"], ["node", "node"], ["domain", "domain"], ["role", "role"],
  ["packs-dir", "packsDir"], ["local-command", "localCommand"], ["ci-command", "ciCommand"],
  ["timeout-ms", "timeoutMs"], ["repo", "repo"], ["artifact-tenant", "artifactTenant"],
  ["harness-cooldown-ms", "harnessCooldownMs"], ["harness-max-waits", "harnessMaxWaits"],
  ["harness-retry-max-attempts", "harnessRetryMaxAttempts"],
  ["harness-retry-base-ms", "harnessRetryBaseMs"],
  ["harness-retry-max-delay-ms", "harnessRetryMaxDelayMs"],
];

/**
 * Resolve the repo/work store/ACP executor/runtime once for a goal. Both
 * `drive` and `continue` share it so retries reuse the same executor session
 * cache and work engine within one process.
 */
async function createGoalDriveRuntime({ flags, deps = {}, goal, repoRoot }) {
  const driveFlags = {};
  for (const [from, to] of CONTINUE_FLAG_MAPPING) {
    if (flags[from] !== undefined) driveFlags[to] = flags[from];
  }
  // Resolve once up front so the work engine reads/declares in the same space.
  const config = resolveGoalWorkConfig({ goal, repoRoot, flags: driveFlags, env: process.env });
  const workUrl = flags["work-url"] ?? flags.store ?? process.env.FACET_WORK_STORE_URL ?? null;
  const explicitRoot = Boolean(flags["work-root"] || flags["work-dir"] || (typeof process.env.FACET_ROOT === "string" && process.env.FACET_ROOT.trim()));
  const backend = flags["work-backend"] ?? (workUrl ? "postgres" : explicitRoot && process.env.FACET_WORK_STORE_BACKEND ? process.env.FACET_WORK_STORE_BACKEND : "auto");
  const root = flags["work-root"] ?? process.env.FACET_ROOT ?? path.join(os.homedir(), ".facet");
  const workDir = flags["work-dir"] ?? path.join(root, "work");
  const workStore = createWorkStore({ dir: workDir, backend, url: workUrl });
  const requestedHarness = typeof flags.harness === "string" && flags.harness.trim() ? flags.harness.trim() : null;
  // Tide lane names (doubao-acp / claude-acp) map to the local ACP catalog
  // name (doubao / claude) that work-session resolves and binds to. An
  // explicit FACET_WORK_ACP_SPEC owns its own harness label, so keep the
  // requested lane verbatim there (resolveWorkAcpAgent requires an exact match).
  const specConfigured = typeof process.env.FACET_WORK_ACP_SPEC === "string" && process.env.FACET_WORK_ACP_SPEC.trim();
  const harness = requestedHarness ? (specConfigured ? requestedHarness : facetHarnessName(requestedHarness)) : null;
  const executors = [];
  if (harness) {
    const availability = await detectWorkHarnessAvailability({ env: process.env, cwd: repoRoot, harness });
    if (!availability.available) {
      await workStore.close?.();
      throw new GoalLoopError(
        "GOAL_HARNESS_UNAVAILABLE",
        `harness '${requestedHarness}'（catalog: ${harness}）不可用：${availability.reason ?? availability.warning ?? "no ACP agent"}`,
        { harness: requestedHarness, catalogHarness: harness },
      );
    }
    executors.push(createSessionHarnessExecutor({
      name: "harness",
      capabilities: [...(config.workerCapabilities ?? [])],
      openSession: (task, meta = {}) => openWorkHarnessSession(task, {
        env: process.env,
        cliHarness: harness,
        cwd: repoRoot,
        attempt: meta?.attempt ?? 1,
        workStore,
        workSpace: config.space,
        workNode: "facet-goal-drive",
        workSurface: "facet.goal_drive",
        acp: deps.acp ?? null,
      }),
    }));
  }
  const workEngine = createWorkEngine({ store: workStore, space: config.space, holder: "facet-goal-drive", executors });
  let artifactStore = null;
  const artifactTenant = flags["artifact-tenant"] ?? process.env.FACET_ARTIFACT_TENANT_ID ?? "default";
  if ((goal.contract?.artifacts?.length ?? 0) > 0) {
    artifactStore = createArtifactLedgerStore({ env: process.env });
  }
  const cleanup = async () => {
    try { await artifactStore?.close?.(); } catch { /* best-effort close */ }
    try { await workStore?.close?.(); } catch { /* best-effort close */ }
  };
  return { repoRoot, driveFlags, config, workStore, workEngine, artifactStore, artifactTenant, requestedHarness, harness, cleanup };
}

function goalContinueScanOptions(flags) {
  return {
    blueprint: flags.blueprint ?? null,
    domain: flags.domain ?? null,
    changes: commaList(flags.change),
    limit: parseIntFlag(flags["scan-limit"], "scan-limit", { min: 0, max: 200, fallback: 20 }),
    scanBlueprints: !flags["no-blueprints"],
    scanChanges: !flags["no-changes"],
  };
}

/** Persistable invocation context stored on round.execution.driveContext. */
function buildDriveContext({ flags, runtime }) {
  const config = runtime.config;
  const context = {};
  const put = (key, value) => {
    if (value !== undefined && value !== null && value !== "") context[key] = value;
  };
  put("repo", config.repo);
  put("harness", runtime.requestedHarness);
  put("packsDir", config.packsDir);
  put("space", config.space);
  if (flags.project !== undefined) put("project", config.project);
  if (flags.node !== undefined) put("node", config.node);
  if (flags.role !== undefined) put("role", config.role);
  if (flags["local-command"] !== undefined) put("localCommand", config.verification?.localCommand);
  if (flags["ci-command"] !== undefined) put("ciCommand", config.verification?.ciCommand);
  if (flags["timeout-ms"] !== undefined) put("timeoutMs", config.verification?.timeoutMs);
  if (flags["artifact-tenant"] !== undefined) put("artifactTenant", config.artifactTenant);
  return context;
}

/** Fill missing continue flags from the round's recorded driveContext. */
function effectiveContinueFlags(flags, rounds) {
  const open = openRoundOf(Array.isArray(rounds) ? rounds : []);
  const ctx = open?.execution?.driveContext ?? null;
  if (!ctx || typeof ctx !== "object") return { flags, driveContext: null };
  const merged = { ...flags };
  const fill = (flagName, value) => {
    if (merged[flagName] === undefined && value !== undefined && value !== null && value !== "") {
      merged[flagName] = value;
    }
  };
  fill("harness", ctx.harness);
  fill("repo", ctx.repo);
  fill("packs-dir", ctx.packsDir);
  fill("space", ctx.space);
  fill("project", ctx.project);
  fill("node", ctx.node);
  fill("role", ctx.role);
  fill("local-command", ctx.localCommand);
  fill("ci-command", ctx.ciCommand);
  fill("timeout-ms", ctx.timeoutMs);
  fill("artifact-tenant", ctx.artifactTenant);
  return { flags: merged, driveContext: ctx };
}

async function runGoalDrive({ store, flags, deps = {} }) {
  const goalId = requireGoalId(flags);
  const goal = await store.getGoal(goalId);
  if (!goal) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
  const repoRoot = path.resolve(flags.repo ?? process.cwd());
  const runtime = await createGoalDriveRuntime({ flags, deps, goal, repoRoot });
  const { driveFlags, config, workEngine, artifactStore, artifactTenant } = runtime;
  try {
    const scan = Boolean(flags.scan);
    const scanOptions = goalContinueScanOptions(flags);
    const maxSteps = parseIntFlag(flags["max-steps"], "max-steps", { min: 1, max: 100, fallback: 12 });
    const autoContinue = Boolean(flags["auto-continue"] || flags.watch);
    const maxWaitCalls = config.harnessMaxWaits ?? 8;
    const maxCycles = Math.max(1, maxWaitCalls + 4);
    const sleep = typeof deps.sleep === "function"
      ? deps.sleep
      : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    let result = null;
    const allActions = [];
    let cycles = 0;
    let waits = 0;
    for (;;) {
      cycles += 1;
      result = await driveGoal({
        store,
        goalId,
        workEngine,
        repoRoot,
        flags: driveFlags,
        scan: scan && cycles === 1,
        scanOptions,
        dispatch: !flags["no-dispatch"],
        runCi: !flags["no-ci"],
        env: process.env,
        maxSteps,
        artifactStore,
        artifactTenant,
        autoExecute: Boolean(runtime.harness),
        driveContext: buildDriveContext({ flags, runtime }),
      });
      if (Array.isArray(result.actions)) allActions.push(...result.actions);
      if (!autoContinue || result.goalStatus !== "active") break;
      const last = result.actions.length ? result.actions[result.actions.length - 1] : null;
      if (last?.action === "waiting_harness") {
        if (last.retryable === false) break;
        if (waits >= maxWaitCalls || cycles >= maxCycles) {
          result = { ...result, autoContinue: { cycles, waits, exhausted: true, reason: "harness_max_waits" } };
          break;
        }
        waits += 1;
        const delayMs = Number(last.retryAfterMs ?? config.harnessCooldownMs) || 0;
        await sleep(Math.max(0, Math.min(3_600_000, delayMs)));
        continue;
      }
      if (last?.action === "step_limit" && cycles < maxCycles) continue;
      break;
    }
    if (cycles > 1) {
      result = {
        ...result,
        actions: allActions,
        autoContinue: { ...(result.autoContinue ?? {}), cycles, waits },
      };
    }
    const finalAction = result?.actions?.length ? result.actions[result.actions.length - 1]?.action : null;
    if (result?.goalStatus === "active" && finalAction === "waiting_harness") {
      result = {
        ...result,
        resumeHint: `facet goal continue --goal ${goalId} --watch（长时间额度等待；已记录 driveContext 可省略 --harness/--repo）；无人值守可常驻 facet goal continue --all --watch --space ${config.space ?? "<name>"} 或定时 facet goal continue --all --due-only`,
      };
    }
    return result;
  } finally {
    await runtime.cleanup();
  }
}

function continueNotWaitingResult(goalId, info) {
  const reason = info?.reason ?? "no_open_round";
  let hint = "goal 当前不在 harness_blocked 等待态；普通推进用 facet goal drive --goal <id>";
  if (reason === "goal_paused" && info?.pauseReason === "agent_blocked") {
    hint = "goal 因 agent_blocked 暂停，需要先处理阻塞；确认后可执行 facet goal resume --goal <id> 再 continue";
  } else if (reason === "goal_paused") {
    hint = `goal 处于 paused（${info?.pauseReason ?? "unknown"}），continue 不会绕过暂停；确认后执行 facet goal resume --goal <id>（resume 会让控制器/巡检接管下一拍）`;
  } else if (reason === "goal_completed") {
    hint = "goal 已完成；如需继续扩展，用 facet goal add-candidate --goal <id> --file <candidate.json>，已完成的 goal 会自动恢复 active";
  } else if (reason === "no_open_round") {
    hint = "goal 当前没有打开中的 round；用 facet goal drive --goal <id> 推进下一拍";
  }
  return {
    schema: GOAL_CONTINUE_SCHEMA,
    goalId,
    continued: false,
    action: "not_waiting",
    reason,
    goalStatus: info?.goalStatus ?? null,
    pauseReason: info?.pauseReason ?? null,
    hint,
  };
}

async function continueOneGoal(args) {
  const { store, goalId } = args;
  if (typeof store.withAdvisoryLock !== "function") {
    return continueOneGoalUnlocked(args);
  }
  const lock = await store.withAdvisoryLock(
    `${GOAL_CONTINUE_LOCK_PREFIX}${goalId}`,
    () => continueOneGoalUnlocked(args),
  );
  if (!lock.locked) {
    return {
      schema: GOAL_CONTINUE_SCHEMA,
      goalId,
      continued: false,
      action: "busy",
      reason: "goal_continue_locked",
      hint: "另一个进程正在续跑该 goal；本次跳过，稍后巡检会重试",
    };
  }
  return lock.value;
}

async function continueOneGoalUnlocked({
  store,
  flags,
  deps = {},
  goalId,
  now,
  sleep,
  watch,
  wait,
  force,
  maxWaits,
  maxDurationMs,
  backoffMaxMs,
}) {
  const goal = await store.getGoal(goalId);
  if (!goal) throw new GoalLoopError("GOAL_NOT_FOUND", `goal 不存在：${goalId}`, { goalId });
  const rounds = await store.listRounds(goalId);
  const info = harnessWaitInfo(goal, rounds, { now: now() });
  if (!info?.waiting) return continueNotWaitingResult(goalId, info);
  const resolved = effectiveContinueFlags(flags, rounds);
  const effectiveFlags = resolved.flags;
  if (!(typeof effectiveFlags.harness === "string" && effectiveFlags.harness.trim())) {
    return {
      schema: GOAL_CONTINUE_SCHEMA,
      goalId,
      continued: false,
      action: "missing_context",
      reason: "no_harness",
      goalStatus: goal.status,
      failureClass: info.failureClass,
      failureReason: info.failureReason,
      roundId: info.roundId,
      hint: "该 goal 没有记录 driveContext.harness；请显式传 --harness <lane>",
    };
  }
  if (!info.retryable && !force) {
    return {
      schema: GOAL_CONTINUE_SCHEMA,
      goalId,
      continued: false,
      action: "not_retryable",
      reason: "last failure marked non-retryable",
      goalStatus: goal.status,
      failureClass: info.failureClass,
      failureReason: info.failureReason,
      retryable: false,
      roundId: info.roundId,
      harnessRetries: info.harnessRetries,
      hint: "本次中断标为 retryable=false；确认外部条件恢复后加 --force 显式继续",
    };
  }
  if (!watch && !wait && !force && info.remainingMs > 0) {
    return {
      schema: GOAL_CONTINUE_SCHEMA,
      goalId,
      continued: false,
      action: "not_due",
      reason: "cooldown",
      goalStatus: goal.status,
      failureClass: info.failureClass,
      failureReason: info.failureReason,
      retryable: info.retryable,
      roundId: info.roundId,
      retryAt: info.retryAt,
      remainingMs: info.remainingMs,
      harnessRetries: info.harnessRetries,
      hint: "冷却未到点；加 --wait 等待到点续跑一次、--watch 持续等待并自动续跑，或 --force 立即重试",
    };
  }
  const repoRoot = path.resolve(effectiveFlags.repo ?? process.cwd());
  const runtime = await createGoalDriveRuntime({ flags: effectiveFlags, deps, goal, repoRoot });
  const { driveFlags, config, workEngine, artifactStore, artifactTenant } = runtime;
  const scan = Boolean(effectiveFlags.scan);
  const scanOptions = goalContinueScanOptions(effectiveFlags);
  const maxSteps = parseIntFlag(effectiveFlags["max-steps"], "max-steps", { min: 1, max: 100, fallback: 12 });
  const startedAt = now();
  let waitedMs = 0;
  let cycles = 0;
  let waits = 0;
  let pendingDelay = (!force && info.remainingMs > 0) ? info.remainingMs : 0;
  let exhausted = null;
  let result = null;
  const allActions = [];
  const cycleLimit = maxWaits > 0 ? Math.max(4, maxWaits + 10) : 500;
  try {
    for (;;) {
      if (pendingDelay > 0) {
        let delay = pendingDelay;
        if (maxDurationMs > 0) {
          const left = maxDurationMs - Math.max(0, now() - startedAt);
          if (left <= 0) {
            exhausted = { reason: "max_duration" };
            break;
          }
          delay = Math.min(delay, left);
        }
        await sleep(delay);
        waitedMs += delay;
        pendingDelay = 0;
      }
      if (maxDurationMs > 0 && cycles > 0 && now() - startedAt >= maxDurationMs) {
        exhausted = { reason: "max_duration" };
        break;
      }
      if (cycles >= cycleLimit) {
        exhausted = { reason: "max_cycles" };
        break;
      }
      cycles += 1;
      result = await driveGoal({
        store,
        goalId,
        workEngine,
        repoRoot,
        flags: driveFlags,
        scan: scan && cycles === 1,
        scanOptions,
        dispatch: !effectiveFlags["no-dispatch"],
        runCi: !effectiveFlags["no-ci"],
        env: process.env,
        maxSteps,
        artifactStore,
        artifactTenant,
        autoExecute: Boolean(runtime.harness),
        ignoreHarnessWait: Boolean(force),
        driveContext: buildDriveContext({ flags: effectiveFlags, runtime }),
      });
      if (Array.isArray(result.actions)) allActions.push(...result.actions);
      if (result.goalStatus !== "active") break;
      const last = result.actions?.length ? result.actions[result.actions.length - 1] : null;
      if (last?.action === "step_limit") {
        if (!watch) break;
        pendingDelay = 0;
        continue;
      }
      if (last?.action !== "waiting_harness") break;
      if (last.retryable === false && !force) {
        exhausted = { reason: "not_retryable" };
        break;
      }
      if (!watch) break;
      if (maxWaits > 0 && waits >= maxWaits) {
        exhausted = { reason: "max_waits" };
        break;
      }
      const retryAfter = Number(last.retryAfterMs ?? config.harnessCooldownMs);
      const baseDelay = Number.isFinite(retryAfter) && retryAfter >= 0 ? retryAfter : config.harnessCooldownMs;
      const backoffExponent = Math.max(waits, Number(info.harnessRetries) || 0);
      let delay = baseDelay * (2 ** Math.min(backoffExponent, 20));
      if (!Number.isFinite(delay) || delay < 0) delay = baseDelay;
      if (backoffMaxMs > 0) delay = Math.min(delay, backoffMaxMs);
      if (Number.isFinite(retryAfter) && retryAfter > 0) delay = Math.max(delay, retryAfter);
      waits += 1;
      pendingDelay = Math.max(0, delay);
    }
  } finally {
    await runtime.cleanup();
  }
  const lastAction = result?.actions?.length ? result.actions[result.actions.length - 1] : null;
  const mergedActions = cycles > 1 ? allActions : (result?.actions ?? []);
  const finalResult = result ? { ...result, actions: mergedActions } : { goalStatus: goal.status, actions: [] };
  const action = exhausted
    ? "exhausted"
    : finalResult.goalStatus === "completed"
      ? "completed"
      : finalResult.goalStatus === "paused"
        ? "paused"
        : lastAction?.action === "waiting_harness"
          ? "waiting_harness"
          : lastAction?.action ?? "drive";
  return {
    ...finalResult,
    schema: GOAL_CONTINUE_SCHEMA,
    goalId,
    continued: cycles > 0,
    action,
    resumeFrom: {
      roundId: info.roundId,
      failureClass: info.failureClass,
      failureReason: info.failureReason,
      retryable: info.retryable,
      retryAt: info.retryAt,
      harnessRetries: info.harnessRetries,
      nextTaskId: info.nextTaskId,
    },
    continue: {
      watched: Boolean(watch),
      waited: Boolean(wait),
      waitedMs,
      attempts: cycles,
      waits,
      ...(exhausted ? { exhausted: true, reason: exhausted.reason } : {}),
    },
  };
}

async function continueAllOnce({ store, flags, deps = {}, now, sleep, dueOnly, force, backoffMaxMs }) {
  const space = flags.space ?? null;
  const goals = await store.listGoals({ space, status: "active" });
  const items = [];
  let waiting = 0;
  let continued = 0;
  let skipped = 0;
  for (const goal of goals) {
    const rounds = await store.listRounds(goal.goalId);
    const info = harnessWaitInfo(goal, rounds, { now: now() });
    if (!info?.waiting) {
      skipped += 1;
      continue;
    }
    waiting += 1;
    const { flags: effectiveFlags } = effectiveContinueFlags(flags, rounds);
    if (!(typeof effectiveFlags.harness === "string" && effectiveFlags.harness.trim())) {
      skipped += 1;
      items.push({
        goalId: goal.goalId,
        continued: false,
        action: "missing_context",
        goalStatus: goal.status,
        failureClass: info.failureClass,
        hint: "该 goal 没有记录 driveContext.harness；请显式传 --harness <lane>",
      });
      continue;
    }
    if (!info.retryable && !force) {
      skipped += 1;
      items.push({
        goalId: goal.goalId,
        continued: false,
        action: "not_retryable",
        goalStatus: goal.status,
        failureClass: info.failureClass,
        retryable: false,
        hint: "retryable=false；确认外部条件恢复后加 --force",
      });
      continue;
    }
    if (dueOnly && !force && info.remainingMs > 0) {
      skipped += 1;
      items.push({
        goalId: goal.goalId,
        continued: false,
        action: "not_due",
        goalStatus: goal.status,
        failureClass: info.failureClass,
        retryable: info.retryable,
        retryAt: info.retryAt,
        remainingMs: info.remainingMs,
      });
      continue;
    }
    let res;
    try {
      res = await continueOneGoal({
        store,
        flags: { ...effectiveFlags, goal: goal.goalId, all: false, watch: false, wait: false, force: true },
        deps,
        goalId: goal.goalId,
        now,
        sleep,
        watch: false,
        wait: false,
        force: true,
        maxWaits: 0,
        maxDurationMs: 0,
        backoffMaxMs,
      });
    } catch (err) {
      skipped += 1;
      items.push({
        goalId: goal.goalId,
        continued: false,
        action: "error",
        goalStatus: goal.status,
        failureClass: info.failureClass,
        retryable: info.retryable,
        error: { code: err?.code ?? "CONTINUE_FAILED", message: String(err?.message ?? err) },
        hint: "单个目标续跑失败，巡检继续处理其他目标",
      });
      continue;
    }
    if (res.action === "busy") skipped += 1;
    if (res.continued) continued += 1;
    items.push({
      goalId: goal.goalId,
      continued: res.continued,
      action: res.action,
      ...(res.reason ? { reason: res.reason } : {}),
      goalStatus: res.goalStatus ?? null,
      pauseReason: res.pauseReason ?? null,
      failureClass: info.failureClass,
      retryable: info.retryable,
      harnessRetries: res.resumeFrom?.harnessRetries ?? info.harnessRetries,
      ...(res.continue ? { attempts: res.continue.attempts, waits: res.continue.waits } : {}),
      ...(res.hint ? { hint: res.hint } : {}),
      recentActions: (res.actions ?? []).slice(-6),
    });
  }
  return {
    schema: GOAL_CONTINUE_SCHEMA,
    action: "continue_sweep",
    scanned: goals.length,
    waiting,
    continued,
    skipped,
    dueOnly,
    goals: items,
  };
}

/**
 * Resident sweep watcher for `facet goal continue --all --watch`: polls active
 * goals, resumes the ones whose retryAt/backoff is due using each goal's
 * recorded driveContext, and keeps watching until stopped or bounded by
 * --watch-cycles / --continue-max-duration-ms. Each goal gets its own
 * exponential backoff so a day-long quota outage does not hammer ACP.
 */
async function continueAllWatch({
  store,
  flags,
  deps = {},
  now,
  sleep,
  force,
  backoffMaxMs,
  pollMs,
  watchCycles,
  maxDurationMs,
  log,
}) {
  const space = flags.space ?? null;
  const startedAt = now();
  const nextDue = new Map();
  const backoff = new Map();
  const events = [];
  const totals = { attempted: 0, continued: 0, completed: 0, paused: 0, waiting: 0, skipped: 0, errors: 0 };
  let cycles = 0;
  let stopReason = null;
  for (;;) {
    if (maxDurationMs > 0 && now() - startedAt >= maxDurationMs) {
      stopReason = "max_duration";
      break;
    }
    if (watchCycles > 0 && cycles >= watchCycles) {
      stopReason = "max_cycles";
      break;
    }
    cycles += 1;
    const cycleAtMs = now();
    const goals = await store.listGoals({ space, status: "active" });
    let attempted = 0;
    let waiting = 0;
    let nextWakeAt = null;
    const cycleEvents = [];
    for (const goal of goals) {
      const rounds = await store.listRounds(goal.goalId);
      const info = harnessWaitInfo(goal, rounds, { now: cycleAtMs });
      if (!info?.waiting) {
        backoff.delete(goal.goalId);
        nextDue.delete(goal.goalId);
        continue;
      }
      waiting += 1;
      const { flags: effectiveFlags } = effectiveContinueFlags(flags, rounds);
      if (!(typeof effectiveFlags.harness === "string" && effectiveFlags.harness.trim())) {
        totals.skipped += 1;
        nextWakeAt = Math.min(nextWakeAt ?? Infinity, cycleAtMs + pollMs);
        continue;
      }
      if (!info.retryable && !force) continue;
      const dueAt = force
        ? cycleAtMs
        : Math.max(info.retryAtMs ?? cycleAtMs, nextDue.get(goal.goalId) ?? 0);
      if (dueAt > cycleAtMs) {
        nextWakeAt = Math.min(nextWakeAt ?? Infinity, dueAt);
        continue;
      }
      attempted += 1;
      totals.attempted += 1;
      let res;
      try {
        res = await continueOneGoal({
          store,
          flags: { ...effectiveFlags, goal: goal.goalId, all: false, watch: false, wait: false, force: false },
          deps,
          goalId: goal.goalId,
          now,
          sleep,
          watch: false,
          wait: false,
          force: false,
          maxWaits: 0,
          maxDurationMs: 0,
          backoffMaxMs,
        });
      } catch (err) {
        // Isolate per-goal failures (bad ACP wiring, store hiccup, missing repo,
        // etc.) so one broken goal never takes down the resident watcher.
        const prev = backoff.get(goal.goalId) ?? 0;
        const base = Math.max(10, pollMs);
        let delay = base * (2 ** Math.min(prev, 20));
        if (!Number.isFinite(delay) || delay < 0) delay = base;
        if (backoffMaxMs > 0) delay = Math.min(delay, backoffMaxMs);
        backoff.set(goal.goalId, prev + 1);
        nextDue.set(goal.goalId, now() + delay);
        nextWakeAt = Math.min(nextWakeAt ?? Infinity, now() + delay);
        totals.errors += 1;
        const entry = {
          cycle: cycles,
          at: new Date(cycleAtMs).toISOString(),
          goalId: goal.goalId,
          action: "error",
          goalStatus: goal.status,
          failureClass: info.failureClass,
          error: { code: err?.code ?? "CONTINUE_FAILED", message: String(err?.message ?? err) },
        };
        cycleEvents.push(entry);
        if (events.length < 200) events.push(entry);
        continue;
      }
      if (res.continued) totals.continued += 1;
      if (res.action === "completed") totals.completed += 1;
      if (res.action === "paused") totals.paused += 1;
      const last = res.actions?.length ? res.actions[res.actions.length - 1] : null;
      if (res.action === "busy") {
        totals.skipped += 1;
        const due = now() + Math.max(10, pollMs);
        nextDue.set(goal.goalId, due);
        nextWakeAt = Math.min(nextWakeAt ?? Infinity, due);
      } else if (res.action === "waiting_harness" || (res.goalStatus === "active" && last?.action === "waiting_harness")) {
        totals.waiting += 1;
        // Use max(local streak, persisted harnessRetries) so restarting the
        // watcher does not reset a long quota outage back to the shortest delay.
        const prev = Math.max(backoff.get(goal.goalId) ?? 0, Number(info.harnessRetries) || 0);
        const retryAfter = Number(last?.retryAfterMs ?? 30000);
        const base = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 30000;
        let delay = base * (2 ** Math.min(prev, 20));
        if (!Number.isFinite(delay) || delay < 0) delay = base;
        if (backoffMaxMs > 0) delay = Math.min(delay, backoffMaxMs);
        backoff.set(goal.goalId, prev + 1);
        nextDue.set(goal.goalId, now() + delay);
        nextWakeAt = Math.min(nextWakeAt ?? Infinity, now() + delay);
      } else if (res.action === "not_due" && Number.isFinite(Number(res.remainingMs))) {
        const due = now() + Math.max(0, Number(res.remainingMs));
        nextDue.set(goal.goalId, due);
        nextWakeAt = Math.min(nextWakeAt ?? Infinity, due);
      } else {
        backoff.delete(goal.goalId);
        nextDue.delete(goal.goalId);
      }
      const entry = {
        cycle: cycles,
        at: new Date(cycleAtMs).toISOString(),
        goalId: goal.goalId,
        action: res.action,
        ...(res.reason ? { reason: res.reason } : {}),
        goalStatus: res.goalStatus ?? null,
        failureClass: info.failureClass,
        attempts: res.continue?.attempts ?? 0,
        waits: res.continue?.waits ?? 0,
        ...(res.resumeFrom?.nextTaskId ? { nextTaskId: res.resumeFrom.nextTaskId } : {}),
      };
      cycleEvents.push(entry);
      if (events.length < 200) events.push(entry);
    }
    totals.waitingLastScan = waiting;
    if (log) {
      log(JSON.stringify({
        ok: true,
        progress: true,
        schema: GOAL_CONTINUE_SCHEMA,
        action: "continue_watch_tick",
        cycle: cycles,
        at: new Date(cycleAtMs).toISOString(),
        activeGoals: goals.length,
        waiting,
        attempted,
        errors: cycleEvents.filter((e) => e.action === "error").length,
        events: cycleEvents,
      }));
    }
    if (watchCycles > 0 && cycles >= watchCycles) {
      stopReason = "max_cycles";
      break;
    }
    if (maxDurationMs > 0 && now() - startedAt >= maxDurationMs) {
      stopReason = "max_duration";
      break;
    }
    let delay = pollMs;
    if (nextWakeAt != null) delay = Math.max(0, Math.min(pollMs, nextWakeAt - now()));
    if (maxDurationMs > 0) {
      const left = maxDurationMs - (now() - startedAt);
      if (left <= 0) {
        stopReason = "max_duration";
        break;
      }
      delay = Math.min(delay, left);
    }
    if (delay > 0) await sleep(delay);
  }
  return {
    schema: GOAL_CONTINUE_SCHEMA,
    action: "continue_watch",
    watched: true,
    space,
    pollMs,
    cycles,
    waiting: totals.waitingLastScan ?? 0,
    attempted: totals.attempted,
    continued: totals.continued,
    completed: totals.completed,
    paused: totals.paused,
    skipped: totals.skipped,
    errors: totals.errors,
    exhausted: Boolean(stopReason),
    reason: stopReason,
    events,
  };
}

async function runGoalContinue({ store, flags, deps = {} }) {
  const all = Boolean(flags.all);
  const watch = Boolean(flags.watch);
  const wait = Boolean(flags.wait);
  const dueOnly = Boolean(flags["due-only"]);
  const force = Boolean(flags.force);
  const progress = Boolean(flags.progress);
  if (all && wait) {
    throw Object.assign(new Error("--all 不支持 --wait；巡检用 --due-only/--force，或用 --watch 常驻巡守，或针对单个 --goal 使用 --watch"), { code: "USAGE" });
  }
  const goalId = flags.goal !== undefined ? requireGoalId(flags) : null;
  if (!all && !goalId) throw Object.assign(new Error("continue 需要 --goal <id> 或 --all"), { code: "USAGE" });
  if (all && goalId) throw Object.assign(new Error("--goal 与 --all 只能选一个"), { code: "USAGE" });
  const maxWaits = parseIntFlag(flags["continue-max-waits"], "continue-max-waits", { min: 0, max: 10000, fallback: 0 });
  const maxDurationMs = parseIntFlag(flags["continue-max-duration-ms"], "continue-max-duration-ms", { min: 0, max: 7 * 24 * 3600 * 1000, fallback: 0 });
  const backoffMaxMs = parseIntFlag(flags["continue-backoff-max-ms"], "continue-backoff-max-ms", { min: 0, max: 24 * 3600 * 1000, fallback: DEFAULT_CONTINUE_BACKOFF_MAX_MS });
  const pollMs = parseIntFlag(flags["poll-ms"], "poll-ms", { min: 10, max: 3_600_000, fallback: 60_000 });
  const watchCycles = parseIntFlag(flags["watch-cycles"], "watch-cycles", { min: 0, max: 100000, fallback: 0 });
  const sleep = typeof deps.sleep === "function"
    ? deps.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const now = typeof deps.now === "function" ? deps.now : () => Date.now();
  const log = progress && typeof deps.log === "function" ? deps.log : null;
  if (all) {
    if (watch) {
      return continueAllWatch({
        store,
        flags,
        deps: { ...deps, log },
        now,
        sleep,
        force,
        backoffMaxMs,
        pollMs,
        watchCycles,
        maxDurationMs,
        log,
      });
    }
    return continueAllOnce({ store, flags, deps, now, sleep, dueOnly, force, backoffMaxMs });
  }
  return continueOneGoal({ store, flags, deps, goalId, now, sleep, watch, wait, force, maxWaits, maxDurationMs, backoffMaxMs });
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

async function countGoalsAt(url, { timeoutMs = 4000 } = {}) {
  if (!url) return null;
  let pool = null;
  try {
    const { default: pg } = await import("pg");
    pool = new pg.Pool({ connectionString: url, max: 1, connectionTimeoutMillis: timeoutMs, idleTimeoutMillis: 1_000 });
    const ready = await pool.query("select to_regclass('public.goal_loops') as rel");
    if (!ready.rows?.[0]?.rel) return 0;
    const res = await pool.query("select count(*)::int as n from goal_loops");
    return Number(res.rows?.[0]?.n ?? 0);
  } catch {
    return null;
  } finally {
    await pool?.end?.().catch(() => {});
  }
}

/**
 * An empty `facet goal list` usually means "wrong ledger", not "no goals":
 * a stale FACET_PG_URI (for example a retired tunnel kept in
 * ~/.facet/core-env.json) points the CLI at a database the pump never writes.
 * When the selected ledger is empty, probe the shared ledger and say where the
 * goals actually are instead of reporting a silent zero.
 */
async function explainEmptyGoalLedger({ ledger, env = process.env } = {}) {
  const selected = ledger ?? resolveGoalLoopPgLedger({ url: null, env });
  if (!selected?.url) return null;
  const sharedOnlyEnv = {
    ...env,
    FACET_GOAL_DATABASE_URL: "",
    FACET_GOAL_PG_URL: "",
    FACET_PG_URI: "",
    FACET_PG_URL: "",
    // ~/.facet/core-env.json injects TIDE_PG_URI/PLATFORM_PG_URI pointing at
    // the same retired instance; clearing them lets the shared ledger file
    // (~/.facet/tide-pg.env, 5432) be the comparison target.
    TIDE_PG_URI: "",
    TIDE_PG_URL: "",
    PLATFORM_PG_URI: "",
    PLATFORM_PG_URL: "",
    FACET_WORK_STORE_URL: "",
  };
  const shared = resolveGoalLoopPgLedger({ url: null, env: sharedOnlyEnv });
  if (!shared?.url || shared.url === selected.url) return null;
  const goals = await countGoalsAt(shared.url);
  if (!goals) return null;
  return { source: shared.source, ...describeGoalLedger(shared.url), goals };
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
  const allowedCmds = new Set(["declare", "add-candidate", "list", "show", "status", "tick", "event", "pause", "resume", "archive", "scan", "drive", "continue", "quarantine"]);
  if (!allowedCmds.has(cmd)) {
    logError(JSON.stringify(formatError(Object.assign(new Error(`未知子命令：${cmd}`), { code: "USAGE" }))));
    return 2;
  }

  let store = deps.store ?? null;
  let ownsStore = false;
  let artifactStore = null;
  const artifactTenant = flags["artifact-tenant"] ?? process.env.FACET_ARTIFACT_TENANT_ID ?? "default";
  const artifactBaseDir = path.resolve(flags.repo ?? process.cwd());
  const ensureArtifactStore = () => {
    if (!artifactStore) artifactStore = createArtifactLedgerStore({ env: process.env });
    return artifactStore;
  };
  const artifactStoreForGoal = async (goalId) => {
    const goal = await store.getGoal(goalId);
    return (goal?.contract?.artifacts?.length ?? 0) > 0 ? ensureArtifactStore() : null;
  };
  let ledger = null;
  try {
    if (!store) {
      ledger = resolveGoalLoopPgLedger({ url: flags.url ?? null, env: process.env });
      store = createGoalLoopStore({ url: flags.url ?? null, env: process.env });
      ownsStore = true;
      const described = describeGoalLedger(ledger.url);
      if (described && process.env.FACET_GOAL_LEDGER_LOG !== "0") {
        logError(`[goal] ledger ${described.host}:${described.port}/${described.database} (${ledger.source})`);
      }
    }
    let result;
    if (cmd === "declare") {
      const contract = readJsonFile(flags.file, { code: "GOAL_FILE_INVALID" });
      const contractArtifactStore = (contract?.artifacts?.length ?? 0) > 0 ? ensureArtifactStore() : null;
      result = await declareGoal({ store, contract, artifactStore: contractArtifactStore, artifactTenant });
    } else if (cmd === "add-candidate") {
      const goalId = requireGoalId(flags);
      const file = readJsonFile(flags.file, { code: "GOAL_CANDIDATE_FILE_INVALID" });
      const candidates = Array.isArray(file) ? file : file?.candidates !== undefined && !file?.id ? file.candidates : file;
      result = await addGoalCandidates({ store, goalId, candidates, artifactStore: await artifactStoreForGoal(goalId), artifactTenant });
    } else if (cmd === "list") {
      const goals = await listGoalSummaries({ store, space: flags.space ?? null, status: flags.status ?? null, includeArchived: Boolean(flags.all) });
      result = { goals, count: goals.length };
      if (ledger) {
        result.ledger = { source: ledger.source, ...describeGoalLedger(ledger.url) };
        if (goals.length === 0) {
          const elsewhere = await explainEmptyGoalLedger({ ledger, env: process.env });
          if (elsewhere) {
            result.ledger.warning = "empty_ledger_with_goals_elsewhere";
            result.ledger.goalsElsewhere = elsewhere;
            logError(
              `[goal] 警告：当前台账为空，但 ${elsewhere.host}:${elsewhere.port}/${elsewhere.database}（${elsewhere.source}）有 ${elsewhere.goals} 个目标；` +
                "请用 --url 或 FACET_GOAL_DATABASE_URL 指定正确台账（这是台账错位，不是没有目标）",
            );
          }
        }
      }
    } else if (cmd === "show") {
      const goalId = requireGoalId(flags);
      result = await getGoalView({ store, goalId, artifactStore: await artifactStoreForGoal(goalId), artifactTenant, baseDir: artifactBaseDir });
    } else if (cmd === "status") {
      const goalId = requireGoalId(flags);
      const view = await getGoalView({ store, goalId, artifactStore: await artifactStoreForGoal(goalId), artifactTenant, baseDir: artifactBaseDir });
      result = {
        goalId: view.goal.goalId,
        space: view.goal.space,
        status: view.goal.status,
        pauseReason: view.goal.pauseReason,
        updatedAt: view.goal.updatedAt,
        stats: view.stats,
        // Per-round view: multi-node goals rotate rounds across machines, so the
        // operator needs "which round, on which node, which card, how far" in
        // one shot instead of digging into goal_rounds jsonb.
        rounds: (view.rounds ?? []).map((r) => ({
          roundNumber: r.roundNumber,
          roundId: r.roundId,
          candidateId: r.candidateId ?? r.candidate?.id ?? null,
          status: r.status,
          node: r.execution?.node ?? null,
          workTaskId: r.execution?.workTaskId ?? null,
          localAttempts: r.localAttempts ?? 0,
          ciRetries: r.ciRetries ?? 0,
          harnessRetries: r.execution?.harnessRetries ?? 0,
          pauseReason: r.pauseReason ?? null,
          lastEvent: Array.isArray(r.events) && r.events.length ? (r.events[r.events.length - 1]?.type ?? null) : null,
        })),
        // Hosts currently parked for a cooldown (harness-level failures), so the
        // operator can see why a round landed on the machine it did.
        nodeQuarantine: (await store.listNodeQuarantines({ now: Date.now() })).map((q) => ({ nodeId: q.nodeId, quarantinedUntil: q.quarantinedUntil, failures: q.failures, reason: q.reason })),
        nextAction: {
          action: view.nextAction.action,
          ...(view.nextAction.reason ? { reason: view.nextAction.reason } : {}),
          ...(view.nextAction.candidate ? { candidateId: view.nextAction.candidate.id } : {}),
          ...(view.nextAction.round ? { roundId: view.nextAction.round.roundId } : {}),
        },
        ...(view.artifactGate ? { artifactGate: { ...summarizeArtifactGate(view.artifactGate), requirements: view.artifactGate.requirements } } : {}),
        decision: view.goal.decision ?? null,
      };
    } else if (cmd === "quarantine") {
      if (flags.list) {
        const rows = await store.listNodeQuarantines({ now: Date.now() });
        result = { ok: true, count: rows.length, nodes: rows };
      } else if (flags.clear) {
        const nodeId = String(flags.node ?? "").trim();
        if (!nodeId) throw Object.assign(new Error("--clear 需要 --node <id>"), { code: "USAGE" });
        const removed = await store.clearNodeQuarantine(nodeId);
        result = { ok: true, cleared: removed, node: nodeId };
      } else {
        const nodeId = String(flags.node ?? "").trim();
        if (!nodeId) throw Object.assign(new Error("需要 --node <id>"), { code: "USAGE" });
        const seconds = Number(flags.seconds ?? 600);
        if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 86400) {
          throw Object.assign(new Error("--seconds 必须在 1..86400 之间"), { code: "USAGE" });
        }
        const now = Date.now();
        const row = await store.quarantineNode({ nodeId, until: now + Math.floor(seconds * 1000), reason: flags.reason ? String(flags.reason) : "operator_quarantine", now });
        result = { ok: true, node: row };
      }
    } else if (cmd === "tick") {
      const goalId = requireGoalId(flags);
      result = await tickGoal({ store, goalId, artifactStore: await artifactStoreForGoal(goalId), artifactTenant, baseDir: artifactBaseDir });
    } else if (cmd === "event") {
      const goalId = requireGoalId(flags);
      const type = String(flags.type ?? "").trim();
      if (!GOAL_ROUND_EVENT_TYPES.includes(type)) {
        throw Object.assign(new Error(`--type 必须是 ${GOAL_ROUND_EVENT_TYPES.join("|")}`), { code: "USAGE" });
      }
      const event = { type, ...(flags.note ? { note: String(flags.note) } : {}), ...(flags.reason ? { reason: String(flags.reason) } : {}) };
      result = await recordGoalEvent({ store, goalId, event, artifactStore: await artifactStoreForGoal(goalId), artifactTenant, baseDir: artifactBaseDir });
    } else if (cmd === "pause") {
      result = await pauseGoal({ store, goalId: requireGoalId(flags), note: flags.note ?? null, reason: flags.reason ?? null });
    } else if (cmd === "archive") {
      const goalId = requireGoalId(flags);
      result = await archiveGoal({
        store,
        goalId,
        note: flags.note ? String(flags.note) : null,
        reason: flags.reason ? String(flags.reason) : "archived",
      });
    } else if (cmd === "resume") {
      const goalId = requireGoalId(flags);
      result = await resumeGoal({ store, goalId, artifactStore: await artifactStoreForGoal(goalId), artifactTenant, baseDir: artifactBaseDir });
    } else if (cmd === "scan") {
      result = await runGoalScan({ store, flags });
    } else if (cmd === "drive") {
      result = await runGoalDrive({ store, flags, deps });
    } else if (cmd === "continue") {
      result = await runGoalContinue({ store, flags, deps: { ...deps, log } });
    }
    // Goal Loop 是持续工作叙事的权威源之一：每次控制面写操作后自动投影
    // （稳定 eventId 幂等；叙事失败不阻塞控制面，只标注在结果里）。
    const narrativeCmds = new Set(["declare", "add-candidate", "tick", "event", "pause", "resume", "drive", "continue"]);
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
    if (err?.code === "GOAL_NOT_FOUND" && ledger) {
      const elsewhere = await explainEmptyGoalLedger({ ledger, env: process.env }).catch(() => null);
      if (elsewhere) {
        err.details = { ...(err.details ?? {}), ledger: { source: ledger.source, ...describeGoalLedger(ledger.url) }, goalsElsewhere: elsewhere };
        err.message = `${err.message}（当前台账 ${describeGoalLedger(ledger.url)?.host}:${describeGoalLedger(ledger.url)?.port}/${describeGoalLedger(ledger.url)?.database} 里没有；${elsewhere.host}:${elsewhere.port}/${elsewhere.database} 有 ${elsewhere.goals} 个目标，请用 --url 指向该台账）`;
      }
    }
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" ? 2 : 1;
  } finally {
    try {
      await artifactStore?.close?.();
    } catch { /* best-effort close */ }
    if (ownsStore && store) {
      try {
        await store.close?.();
      } catch { /* best-effort close */ }
    }
  }
}