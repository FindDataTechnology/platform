// ── facet fleet: one CLI front door for cross-machine Goal Loop deployments ───
//
// Replaces the per-machine scaffolding (launchd + goal-driver.sh, Windows
// scheduled task + work-node.cmd, hand-exported env vars) with FACET-native
// commands driven by one declarative `facet-fleet/1` config:
//
//   facet fleet init [--file <path>] [--force]
//   facet fleet doctor [--config <path>] [--role controller|node|all]
//   facet fleet status [--config <path>] [--space <name>]
//   facet fleet up [--config <path>] [--poll-ms N] [--max-cycles N] ...
//   facet fleet node [up] [--config <path>] [--interval-ms N]
//
// `up` is the resident controller loop (poll active goals → drive each through
// the same goal drive runtime). `node` delegates to `facet work up` with the
// node section mapped onto existing FACET_WORK_* settings, so the work kernel
// and Goal Loop stay the single implementation.

import fs from "node:fs";
import path from "node:path";
import {
  DEFAULT_FLEET_CONTROLLER_MAX_STEPS,
  controllerEnv,
  fleetConfigTemplate,
  loadFleetConfig,
  nodeEnv,
  redactUrl,
  resolveFleetConfigPath,
} from "../../lib/fleet-config.js";
import { runFleetController } from "../../lib/fleet-controller.js";
import {
  DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS,
  DEFAULT_FLEET_LEADER_RETRY_MS,
  FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS,
  createFleetLeaderElector,
  defaultFleetInstanceId,
  fleetLeaderLockKey,
  readFleetControllers,
  readFleetLeaderHistory,
} from "../../lib/fleet-leader-election.js";
import { createGoalLoopStore } from "../../lib/goal-loop-store.js";
import { listGoalSummaries } from "../../lib/goal-loop-controller.js";
import { createWorkStore } from "../../packages/facet-kernel/src/work-store.js";
import { goalMain } from "./goal-commands.mjs";
import { workMain } from "./work-commands.mjs";

export const FLEET_USAGE = [
  "usage: facet fleet <init|doctor|status|up|node> [options]",
  "",
  "  init [--file <path>] [--force]",
  "      写入 facet-fleet/1 配置模板；默认路径 $FACET_FLEET_CONFIG 或 ~/.facet/fleet.json。",
  "  doctor [--config <path>] [--role controller|node|all]",
  "      校验配置、路径与 PG 连通性；不健康时退出码 1（结构化 checks 落 stdout）。",
  "  status [--config <path>] [--space <name>] [--history N]",
  "      汇总 active/paused/completed goals、work 任务状态、节点在线情况与 controller leader（controllers）；",
  "      controllers 每个副本带 leader 自检/降级快照（isLeader/role、leaderCheckTimeoutMs、leaderHeartbeatMs、",
  "      losses、heartbeatAt、lastError、snapshotAt、snapshotStale），分区自降后显示为非 leader 并可诊断；",
  "      controllers.snapshot 明确快照读取状态：available=false 时带 error（表缺失/不可读不再静默降级），",
  "      staleCount 是被 kill -9 或长期无心跳的副本留下的陈旧快照数。--history N 额外返回最近 N 条",
  "      leader 降级时间线（fleet_leader_status_history，role 变化与 losses 递增各记一条）。",
  "  up [--config <path>] [--poll-ms N] [--max-cycles N] [--max-duration-ms N]",
  "     [--max-steps N] [--space <name>] [--goal <id>] [--instance-id <id>] [--leader-retry-ms N]",
  "     [--leader-check-timeout-ms N]",
  "      控制面常驻：轮询 active goals，逐个执行 goal drive（内含交付合并与验证）；",
  "      多副本选主：PG advisory lock 单 leader 驱动，其余 standby 待命，leader 挂掉后自动接管；",
  "      leader 心跳自检：PG 分区无响应超过 --leader-check-timeout-ms（默认 10000，≤30000 预算）",
  "      即自我降级 standby 并停止驱动 goal，分区恢复后重新参选；",
  "      替代 launchd 里的 goal-driver.sh 外壳循环。",
  "  node [up] [--config <path>] [--interval-ms N]",
  "      worker 节点常驻：把 node 配置映射到 FACET_WORK_* 后调用 facet work up；",
  "      替代 Windows 计划任务里的 work-node.cmd 环境变量拼装。",
  "  tenant-quota [--url <pg url>] [--schema <name>] [--tenant <id>]",
  "     [--max-concurrent N] [--weight N] [--force] [--runner-id <id>] [--json]",
  "     共享租户配额账本的运维入口：不带 --max-concurrent 时打印当前租户槽位/等待/权重/策略冲突快照；",
  "     带 --tenant 与 --max-concurrent 时声明租户策略，与既有声明不同且未加 --force 会被拒绝",
  "     并记录冲突（退出码 3），--force 才覆盖（旧的冲突记录仍留在表里可查）。",
  "     连接串取 --url 或 AGENT_RUNNER_TENANT_QUOTA_PG_URL，schema 取 --schema 或",
  "     AGENT_RUNNER_TENANT_QUOTA_PG_SCHEMA（默认 public）——必须与 agent-runner 一致。",
  "",
  "common options: --config <path>  --json  --help",
].join("\n");

const MAX_INT = 2_147_483_647;
const BOOLEAN_FLAGS = new Set(["help", "json", "force"]);

function parseFleetArgs(argv) {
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
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE", exitCode: 2 });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function usageError(message) {
  return Object.assign(new Error(message), { code: "USAGE", exitCode: 2 });
}

function intFlag(value, name, { min = 0, max = MAX_INT, fallback = null } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw usageError(`--${name} 必须是 ${min}..${max} 的整数`);
  }
  return n;
}

function configError(message, details = {}) {
  return Object.assign(new Error(message), { code: "FLEET_CONFIG_INVALID", details });
}

function jsonLine(value) {
  return JSON.stringify(value);
}

function errorPayload(err) {
  return {
    ok: false,
    error: {
      code: typeof err?.code === "string" && err.code ? err.code : "FLEET_CLI_ERROR",
      message: String(err?.message ?? err),
      ...(err?.details && typeof err.details === "object" ? { details: err.details } : {}),
    },
  };
}

function requireController(config, file) {
  if (!config.controller) throw configError(`fleet config 缺少 controller 段：${file}`, { file, section: "controller" });
  return config.controller;
}

function requireNode(config, file) {
  if (!config.node) throw configError(`fleet config 缺少 node 段：${file}`, { file, section: "node" });
  return config.node;
}

function envString(env, key) {
  const value = env?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function effectiveConfig(config, env) {
  const envWorkUrl = envString(env, "FACET_WORK_STORE_URL");
  const envGoalUrl = envString(env, "FACET_GOAL_DATABASE_URL");
  const controllerWorkUrl = config.controller?.workUrl ?? envWorkUrl;
  const goalUrl = config.controller?.goalUrl ?? envGoalUrl;
  return {
    ...config,
    ...(config.controller
      ? { controller: { ...config.controller, goalUrl, workUrl: controllerWorkUrl } }
      : {}),
    ...(config.node
      ? { node: { ...config.node, workUrl: config.node.workUrl ?? controllerWorkUrl ?? envWorkUrl } }
      : {}),
  };
}

function check(id, ok, message, { severity = "error", ...extra } = {}) {
  return { id, ok: Boolean(ok), severity, message, ...extra };
}

function defaultCreateWorkStore({ url }) {
  return createWorkStore({ url, backend: "auto" });
}

function makeFactories(deps) {
  return {
    goal: deps.createGoalStore ?? (({ url, env }) => createGoalLoopStore({ url, env })),
    work: deps.createWorkStore ?? defaultCreateWorkStore,
  };
}

/** Snapshot only the keys an overlay touches, apply it to process.env, return restore(). */
function applyProcessEnvOverlay(overlay) {
  const previous = new Map();
  for (const [key, value] of Object.entries(overlay)) {
    previous.set(key, Object.hasOwn(process.env, key) ? process.env[key] : undefined);
    process.env[key] = String(value);
  }
  return () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function formatStaleNode(entry, now) {
  const staleAfterMs = Number.isFinite(Number(entry?.staleAfterMs)) ? Number(entry.staleAfterMs) : 180_000;
  const heartbeatAt = Number(entry?.heartbeatAt ?? 0);
  return {
    nodeId: entry?.nodeId ?? null,
    status: heartbeatAt + staleAfterMs >= now ? "online" : "stale",
    capabilities: Array.isArray(entry?.capabilities) ? entry.capabilities : [],
    projects: Array.isArray(entry?.projects) ? entry.projects : [],
    harness: entry?.harness ?? null,
    heartbeatAt: entry?.heartbeatAt ?? null,
    lastSeenAgoMs: heartbeatAt > 0 ? Math.max(0, now - heartbeatAt) : null,
  };
}

async function cmdInit({ flags, deps = {} }) {
  const env = deps.env ?? process.env;
  const file = flags.file ? path.resolve(String(flags.file)) : resolveFleetConfigPath({ flags, env, home: deps.home });
  const existed = fs.existsSync(file);
  if (existed && !flags.force) {
    throw Object.assign(new Error(`fleet config 已存在：${file}（加 --force 覆盖）`), {
      code: "FLEET_CONFIG_EXISTS",
      details: { file },
    });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(fleetConfigTemplate(), null, 2)}\n`, "utf8");
  const payload = { ok: true, action: "fleet_init", file, overwritten: existed && Boolean(flags.force) };
  (deps.log ?? console.log)(jsonLine(payload));
  return 0;
}

async function doctorController({ config, checks, factories, env }) {
  const c = requireController(config, "controller");
  const goalUrl = c.goalUrl;
  const workUrl = c.workUrl;
  checks.push(check("controller.goalUrl", Boolean(goalUrl), goalUrl ? `goal store: ${redactUrl(goalUrl)}` : "缺少 controller.goalUrl"));
  checks.push(check("controller.workUrl", Boolean(workUrl), workUrl ? `work store: ${redactUrl(workUrl)}` : "缺少 controller.workUrl"));
  checks.push(check("controller.repo", Boolean(c.repo), c.repo ? `repo: ${c.repo}` : "缺少 controller.repo"));
  if (c.repo) {
    const exists = fs.existsSync(c.repo);
    checks.push(check("controller.repo.exists", exists, exists ? `repo 存在：${c.repo}` : `repo 不存在：${c.repo}`));
  }
  if (c.packsDir) {
    const exists = fs.existsSync(c.packsDir);
    checks.push(check("controller.packsDir.exists", exists, exists ? `packsDir 存在：${c.packsDir}` : `packsDir 不存在：${c.packsDir}`));
  }
  if (goalUrl) {
    let store = null;
    try {
      store = factories.goal({ url: goalUrl, env });
      const goals = await store.listGoals({ space: c.space ?? null });
      checks.push(check("controller.goalStore.connect", true, `goal store 可连接（${Array.isArray(goals) ? goals.length : 0} 个目标）`));
    } catch (err) {
      checks.push(check("controller.goalStore.connect", false, `goal store 连接失败：${err?.message ?? err}`, {
        error: { code: err?.code ?? null, message: String(err?.message ?? err) },
      }));
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
    }
  }
  if (workUrl) {
    let store = null;
    try {
      store = factories.work({ url: workUrl, env });
      const nodes = typeof store.listNodes === "function" ? store.listNodes() : [];
      checks.push(check("controller.workStore.connect", true, `work store 可连接（${Array.isArray(nodes) ? nodes.length : 0} 个节点）`));
    } catch (err) {
      checks.push(check("controller.workStore.connect", false, `work store 连接失败：${err?.message ?? err}`, {
        error: { code: err?.code ?? null, message: String(err?.message ?? err) },
      }));
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
    }
  }
}

async function doctorNode({ config, checks, factories, env }) {
  const n = requireNode(config, "node");
  checks.push(check("node.workUrl", Boolean(n.workUrl), n.workUrl ? `work store: ${redactUrl(n.workUrl)}` : "缺少 node.workUrl"));
  checks.push(check("node.node", Boolean(n.node), n.node ? `node id: ${n.node}` : "缺少 node.node"));
  const projectIds = Object.keys(n.projects ?? {});
  checks.push(check(
    "node.projects",
    projectIds.length > 0,
    projectIds.length > 0 ? `projects: ${projectIds.join(", ")}` : "node.projects 为空（至少配置一个 project → 工作区路径）",
    { severity: "warn" },
  ));
  const harnessConfigured = Boolean(n.harness || n.acpSpec);
  checks.push(check(
    "node.harness",
    harnessConfigured,
    harnessConfigured ? "已配置 harness/acpSpec" : "未配置 node.harness 或 node.acpSpec（只能运行不需要 harness 的任务）",
    { severity: "warn" },
  ));
  if (n.workUrl) {
    let store = null;
    try {
      store = factories.work({ url: n.workUrl, env });
      const nodes = typeof store.listNodes === "function" ? store.listNodes() : [];
      checks.push(check("node.workStore.connect", true, `work store 可连接（${Array.isArray(nodes) ? nodes.length : 0} 个节点）`));
    } catch (err) {
      checks.push(check("node.workStore.connect", false, `work store 连接失败：${err?.message ?? err}`, {
        error: { code: err?.code ?? null, message: String(err?.message ?? err) },
      }));
    } finally {
      try { await store?.close?.(); } catch { /* best-effort */ }
    }
  }
}

async function cmdDoctor({ flags, deps = {} }) {
  const log = deps.log ?? ((line) => console.log(line));
  const role = flags.role ?? "all";
  if (!["controller", "node", "all"].includes(role)) {
    throw usageError("--role 必须是 controller|node|all");
  }
  const { file, config } = loadFleetConfig({ flags, env: deps.env ?? process.env, home: deps.home });
  const env = deps.env ?? process.env;
  const checks = [];
  const factories = makeFactories(deps);
  const resolvedConfig = effectiveConfig(config, env);
  if (role === "controller" || role === "all") {
    if (role === "all" && !config.controller) {
      checks.push(check("controller.section", true, "未配置 controller 段（跳过）", { severity: "warn" }));
    } else {
      await doctorController({ config: resolvedConfig, checks, factories, env });
    }
  }
  if (role === "node" || role === "all") {
    if (role === "all" && !config.node) {
      checks.push(check("node.section", true, "未配置 node 段（跳过）", { severity: "warn" }));
    } else {
      await doctorNode({ config: resolvedConfig, checks, factories, env });
    }
  }
  const healthy = checks.every((item) => item.ok || item.severity === "warn");
  const payload = {
    ok: healthy,
    schema: "fleet-doctor/1",
    action: "fleet_doctor",
    configFile: file,
    role,
    healthy,
    checks,
  };
  log(jsonLine(payload));
  return healthy ? 0 : 1;
}

async function cmdStatus({ flags, deps = {} }) {
  const { file, config } = loadFleetConfig({ flags, env: deps.env ?? process.env, home: deps.home });
  const baseEnv = deps.env ?? process.env;
  const env = controllerEnv(config, baseEnv);
  const resolved = effectiveConfig(config, baseEnv);
  const controller = resolved.controller ?? null;
  const node = resolved.node ?? null;
  const workUrl = controller?.workUrl ?? node?.workUrl ?? envString(baseEnv, "FACET_WORK_STORE_URL");
  const goalUrl = controller?.goalUrl ?? envString(baseEnv, "FACET_GOAL_DATABASE_URL");
  if (!workUrl) throw configError("fleet status 需要 controller.workUrl 或 node.workUrl", { file });
  const space = flags.space ?? controller?.space ?? node?.space ?? "local";
  const now = typeof deps.now === "function" ? deps.now() : Date.now();
  const factories = makeFactories(deps);
  let goalStore = null;
  let workStore = null;
  try {
    const goals = [];
    if (goalUrl) {
      goalStore = factories.goal({ url: goalUrl, env });
      const summaries = await listGoalSummaries({ store: goalStore, space });
      const wanted = flags.goal ? String(flags.goal) : null;
      for (const summary of summaries) {
        if (wanted && summary.goalId !== wanted) continue;
        const open = summary.openRound ?? null;
        goals.push({
          goalId: summary.goalId,
          space: summary.space,
          status: summary.status,
          title: summary.title,
          pauseReason: summary.pauseReason ?? null,
          updatedAt: summary.updatedAt,
          stats: summary.stats,
          openRound: open
            ? {
                roundId: open.roundId,
                roundNumber: open.roundNumber,
                candidateId: open.candidateId,
                status: open.status,
                workTaskId: open.execution?.workTaskId ?? null,
                workState: open.execution?.workState ?? null,
              }
            : null,
        });
      }
    }
    workStore = factories.work({ url: workUrl, env });
    const listedTasks = typeof workStore.listTasks === "function" ? workStore.listTasks(space) : [];
    const tasks = [...listedTasks].sort((a, b) => Number(b?.updatedAt ?? 0) - Number(a?.updatedAt ?? 0));
    const states = {};
    for (const task of tasks) {
      const state = task?.state ?? "unknown";
      states[state] = (states[state] ?? 0) + 1;
    }
    const nodes = typeof workStore.listNodes === "function" ? workStore.listNodes() : [];
    const formattedNodes = nodes.map((entry) => formatStaleNode(entry, now)).sort((a, b) => String(a.nodeId).localeCompare(String(b.nodeId)));
    let controllers = null;
    let leaderHistory = null;
    if (goalUrl && flags.history !== undefined) {
      const limit = intFlag(flags.history, "history", { min: 1, max: 500, fallback: 20 });
      const readHistory = deps.readFleetLeaderHistory ?? ((options) => readFleetLeaderHistory({ url: goalUrl, env, ...options }));
      try {
        leaderHistory = await readHistory({ space, limit });
      } catch (err) {
        leaderHistory = { available: false, space, limit, rows: [], reason: String(err?.message ?? err) };
      }
    }
    if (goalUrl) {
      const readControllers =
        deps.readFleetControllers ?? ((options) => readFleetControllers({ url: goalUrl, env, ...options }));
      try {
        controllers = await readControllers({ space });
      } catch (err) {
        const message = String(err?.message ?? err);
        controllers = {
          available: false,
          source: "pg_advisory_lock",
          lockKey: fleetLeaderLockKey(space),
          space,
          leaderCount: 0,
          leader: null,
          leaders: [],
          standbys: [],
          replicas: [],
          // Same shape as the healthy path: `snapshot.available === false` is
          // the machine-readable "no leader status snapshot" signal.
          snapshot: {
            available: false,
            publishedCount: 0,
            error: { code: typeof err?.code === "string" && err.code ? err.code : "FLEET_SNAPSHOT_UNAVAILABLE", message },
          },
          error: message,
        };
      }
    }
    const payload = {
      ok: true,
      schema: "fleet-status/1",
      action: "fleet_status",
      configFile: file,
      space,
      ...(controllers ? { controllers } : {}),
      ...(leaderHistory ? { leaderHistory } : {}),
      goals,
      work: {
        count: tasks.length,
        states,
        tasks: tasks.slice(0, 50).map((task) => ({
          id: task.id,
          state: task.state,
          updatedAt: task.updatedAt ?? null,
          ...(task.stateReason ? { stateReason: task.stateReason } : {}),
          ...(task.leaseHolder ? { leaseHolder: task.leaseHolder } : {}),
        })),
      },
      nodes: formattedNodes,
    };
    (deps.log ?? console.log)(jsonLine(payload));
    return 0;
  } finally {
    try { await goalStore?.close?.(); } catch { /* best-effort */ }
    try { await workStore?.close?.(); } catch { /* best-effort */ }
  }
}

function buildControllerDriveArgv(goalId, { controller, flags, maxSteps, space, goalUrl, workUrl }) {
  const argv = ["drive", "--goal", goalId, "--repo", controller.repo, "--max-steps", String(maxSteps)];
  if (space) argv.push("--space", space);
  if (controller.packsDir) argv.push("--packs-dir", controller.packsDir);
  if (controller.project) argv.push("--project", controller.project);
  if (controller.node) argv.push("--node", controller.node);
  if (controller.role) argv.push("--role", controller.role);
  if (controller.harness) argv.push("--harness", controller.harness);
  if (workUrl) argv.push("--work-url", workUrl);
  if (goalUrl) argv.push("--url", goalUrl);
  void flags;
  return argv;
}

function parseGoalOutput(lines) {
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const text = String(lines[i] ?? "").trim();
    if (!text.startsWith("{")) continue;
    try {
      return JSON.parse(text);
    } catch { /* keep scanning */ }
  }
  return null;
}

async function cmdUp({ flags, deps = {} }) {
  const baseEnv = deps.env ?? process.env;
  const { file, config } = loadFleetConfig({ flags, env: baseEnv, home: deps.home });
  const resolved = effectiveConfig(config, baseEnv);
  const controller = resolved.controller ? requireController(resolved, file) : null;
  if (!controller) throw configError(`fleet config 缺少 controller 段：${file}`, { file, section: "controller" });
  const goalUrl = controller.goalUrl;
  const workUrl = controller.workUrl;
  if (!goalUrl) throw configError("fleet up 需要 controller.goalUrl 或环境变量 FACET_GOAL_DATABASE_URL", { file, field: "controller.goalUrl" });
  if (!workUrl) throw configError("fleet up 需要 controller.workUrl 或环境变量 FACET_WORK_STORE_URL", { file, field: "controller.workUrl" });
  if (!controller.repo) throw configError("fleet up 需要 controller.repo", { file, field: "controller.repo" });
  const pollMs = intFlag(flags["poll-ms"], "poll-ms", { min: 10, max: 3_600_000, fallback: controller.pollMs });
  const maxCycles = intFlag(flags["max-cycles"], "max-cycles", { min: 0, max: MAX_INT, fallback: 0 });
  const maxDurationMs = intFlag(flags["max-duration-ms"], "max-duration-ms", { min: 0, max: 7 * 24 * 3600 * 1000, fallback: 0 });
  const maxSteps = intFlag(flags["max-steps"], "max-steps", { min: 1, max: 100, fallback: controller.maxSteps ?? DEFAULT_FLEET_CONTROLLER_MAX_STEPS });
  const leaderRetryMs = intFlag(flags["leader-retry-ms"], "leader-retry-ms", {
    min: 100,
    max: 600_000,
    fallback: DEFAULT_FLEET_LEADER_RETRY_MS,
  });
  const leaderCheckTimeoutMs = intFlag(flags["leader-check-timeout-ms"], "leader-check-timeout-ms", {
    min: 100,
    max: FLEET_LEADER_CHECK_TIMEOUT_BUDGET_MS,
    fallback: DEFAULT_FLEET_LEADER_CHECK_TIMEOUT_MS,
  });
  const space = flags.space ?? controller.space ?? null;
  const mergedEnv = controllerEnv(resolved, baseEnv);
  // goal-commands reads process.env inside its runtime, so the config-derived
  // values are active for the duration of the resident loop (restored after).
  const restoreEnv = applyProcessEnvOverlay(controllerEnv(resolved, {}));

  const log = deps.log ?? ((line) => console.log(line));
  const factories = makeFactories(deps);
  let goalStore = deps.goalStore ?? null;
  const ownsStore = !goalStore;
  if (!goalStore) goalStore = factories.goal({ url: goalUrl, env: mergedEnv });

  // Leader election: one replica drives, every other replica stays standby
  // and takes over when the leader's PG session (or process) goes away.
  const requestedInstanceId =
    flags["instance-id"] !== undefined && String(flags["instance-id"]).trim()
      ? String(flags["instance-id"]).trim()
      : null;
  const elector =
    deps.leaderElector ??
    (deps.createLeaderElector ?? createFleetLeaderElector)({
      url: goalUrl,
      env: mergedEnv,
      space: space ?? "default",
      instanceId: requestedInstanceId ?? defaultFleetInstanceId(baseEnv),
      retryMs: leaderRetryMs,
      leaderCheckTimeoutMs,
    });
  const instanceId =
    requestedInstanceId ??
    (typeof elector.instanceId === "string" && elector.instanceId ? elector.instanceId : defaultFleetInstanceId(baseEnv));

  const invokeGoal = deps.goalMain ?? goalMain;
  const driveGoal = async (goal) => {
    const argv = buildControllerDriveArgv(goal.goalId, { controller, flags, maxSteps, space, goalUrl, workUrl });
    const lines = [];
    const driveLog = (line) => { lines.push(String(line)); };
    const driveLogError = (line) => { lines.push(String(line)); };
    const driveDeps = {
      ...(deps.acp ? { acp: deps.acp } : {}),
      store: goalStore,
      log: driveLog,
      logError: driveLogError,
      ...(deps.syncNarrative !== undefined ? { syncNarrative: deps.syncNarrative } : {}),
    };
    const code = await invokeGoal(argv, driveDeps);
    const payload = parseGoalOutput(lines);
    if (code !== 0) {
      const err = new Error(payload?.error?.message ?? `goal drive 失败（exit ${code}）`);
      err.code = payload?.error?.code ?? "FLEET_DRIVE_FAILED";
      err.details = payload?.error?.details ?? null;
      throw err;
    }
    if (!payload) throw Object.assign(new Error("goal drive 未返回可解析的 JSON"), { code: "FLEET_DRIVE_OUTPUT_INVALID" });
    return payload;
  };

  const controllerAbort = new AbortController();
  const onSignal = () => controllerAbort.abort();
  const installSignals = deps.installSignalHandlers !== false;
  if (installSignals) {
    process.once("SIGINT", onSignal);
    process.once("SIGTERM", onSignal);
  }
  const sleep = typeof deps.sleep === "function"
    ? deps.sleep
    : (ms) => new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
          clearTimeout(timer);
          controllerAbort.signal.removeEventListener("abort", done);
          resolve();
        }
        controllerAbort.signal.addEventListener("abort", done, { once: true });
      });
  try {
    const summary = await runFleetController({
      listActiveGoals: async () => {
        const goals = await goalStore.listGoals({ space, status: "active" });
        const wanted = flags.goal ? String(flags.goal) : null;
        return wanted ? goals.filter((goal) => goal.goalId === wanted) : goals;
      },
      driveGoal,
      pollMs,
      maxCycles,
      maxDurationMs,
      now: typeof deps.now === "function" ? deps.now : () => Date.now(),
      sleep,
      log: (line) => log(line),
      signal: controllerAbort.signal,
      leadership: elector,
    });
    log(jsonLine({ ok: true, ...summary, action: "fleet_up", configFile: file, space, instanceId }));
    return 0;
  } finally {
    if (installSignals) {
      process.removeListener("SIGINT", onSignal);
      process.removeListener("SIGTERM", onSignal);
    }
    if (typeof elector.release === "function") {
      try { await elector.release(); } catch { /* best-effort */ }
    }
    if (ownsStore) {
      try { await goalStore?.close?.(); } catch { /* best-effort */ }
    }
    restoreEnv();
  }
}

function buildNodeWorkArgv({ node, flags }) {
  const argv = ["up"];
  if (flags.root) argv.push("--root", String(flags.root));
  if (node.workUrl) argv.push("--store", node.workUrl);
  if (node.node) argv.push("--node", node.node);
  const space = flags.space ?? node.space;
  if (space) argv.push("--space", space);
  if (node.capabilities?.length) argv.push("--capabilities", node.capabilities.join(","));
  if (node.projects && Object.keys(node.projects).length) argv.push("--projects", JSON.stringify(node.projects));
  const harness = flags.harness ?? node.harness;
  if (harness) argv.push("--harness", String(harness));
  const intervalMs = flags["interval-ms"] !== undefined ? flags["interval-ms"] : node.intervalMs;
  if (intervalMs !== undefined && intervalMs !== null) argv.push("--interval-ms", String(intervalMs));
  if (node.tickTtlMs !== undefined && node.tickTtlMs !== null) argv.push("--tick-ttl-ms", String(node.tickTtlMs));
  if (node.taskTtlMs !== undefined && node.taskTtlMs !== null) argv.push("--task-ttl-ms", String(node.taskTtlMs));
  if (node.nodeStaleMs !== undefined && node.nodeStaleMs !== null) argv.push("--node-stale-ms", String(node.nodeStaleMs));
  for (const passthrough of ["tool-endpoint", "tool-name", "tool-capabilities", "tool-token", "tool-executor", "tool-timeout-ms"]) {
    if (flags[passthrough] !== undefined) argv.push(`--${passthrough}`, String(flags[passthrough]));
  }
  return argv;
}

async function cmdNode({ flags, deps = {} }) {
  const baseEnv = deps.env ?? process.env;
  const { file, config } = loadFleetConfig({ flags, env: baseEnv, home: deps.home });
  const resolved = effectiveConfig(config, baseEnv);
  const node = resolved.node ? requireNode(resolved, file) : null;
  if (!node) throw configError(`fleet config 缺少 node 段：${file}`, { file, section: "node" });
  if (!node.workUrl) throw configError("fleet node 需要 node.workUrl 或环境变量 FACET_WORK_STORE_URL", { file, field: "node.workUrl" });
  if (!node.node) throw configError("fleet node 需要 node.node", { file, field: "node.node" });
  const mergedEnv = nodeEnv(resolved, baseEnv);
  const argv = buildNodeWorkArgv({ node, flags });
  const invokeWork = deps.workMain ?? workMain;
  return invokeWork(argv, { ...deps, env: mergedEnv });
}

// Shared tenant quota ledger ops (us-wxr-tenant-policy-conflict admin entry):
// fleet up/status talk to the Goal Loop store, but tenant quotas live in the
// agent-runner ledger database, so this command takes that URL explicitly and
// reuses the runner's own ledger module — no second implementation of the
// policy/conflict rules.
async function cmdTenantQuota({ flags, deps = {} }) {
  const log = deps.log ?? ((line) => console.log(line));
  const env = deps.env ?? process.env;
  const url = flags.url != null ? String(flags.url).trim() : String(env.AGENT_RUNNER_TENANT_QUOTA_PG_URL ?? "").trim();
  if (!url) {
    throw usageError("fleet tenant-quota 需要 --url 或 AGENT_RUNNER_TENANT_QUOTA_PG_URL（与 agent-runner 同一个库）");
  }
  const schema = String(flags.schema ?? env.AGENT_RUNNER_TENANT_QUOTA_PG_SCHEMA ?? "public").trim() || "public";
  const tenant = flags.tenant != null ? String(flags.tenant).trim() : "";
  const maxConcurrent = intFlag(flags["max-concurrent"], "max-concurrent", { min: 1, fallback: null });
  const weight = intFlag(flags.weight, "weight", { min: 1, fallback: null });
  if (!tenant && maxConcurrent != null) throw usageError("声明策略需要 --tenant");
  if (tenant && maxConcurrent == null) throw usageError("--tenant 只用于声明：需要同时给 --max-concurrent");
  const force = flags.force === true;
  const runnerId = flags["runner-id"] != null ? String(flags["runner-id"]).trim() : null;

  const { Pool } = deps.pg ?? (await import("pg"));
  const { createPostgresTenantQuotaLedger } = deps.ledgerModule ?? (await import("../../agent-runner/tenant-quota-ledger.mjs"));
  const pool = deps.pool ?? new Pool({ connectionString: url });
  const ownsPool = !deps.pool;
  const ledger = createPostgresTenantQuotaLedger({ pool, schema, log: null });
  try {
    await ledger.ensureSchema();
    const payload = {
      ok: true,
      ledger: { kind: ledger.kind, schema: ledger.schema, channel: ledger.channel, slotTtlMs: ledger.slotTtlMs },
    };
    if (tenant && maxConcurrent != null) {
      const policy = await ledger.declarePolicy(tenant, {
        maxConcurrent,
        ...(weight != null ? { weight } : {}),
        force,
        runnerId,
      });
      payload.declared = policy;
    }
    payload.snapshot = await ledger.snapshot();
    payload.stats = ledger.stats();
    if (flags.json) {
      log(jsonLine(payload));
    } else {
      log(`ledger ${payload.ledger.kind} schema=${payload.ledger.schema} slot_ttl_ms=${payload.ledger.slotTtlMs ?? "off"}`);
      if (payload.declared) {
        log(
          `declared tenant=${payload.declared.tenant} max_concurrent=${payload.declared.maxConcurrent} weight=${payload.declared.weight}` +
            (payload.declared.overridden ? ` overridden_previous=${JSON.stringify(payload.declared.previous)}` : payload.declared.unchanged ? " unchanged" : ""),
        );
      }
      for (const t of payload.snapshot.tenants) {
        log(`tenant=${t.tenant} active=${t.active} waiting=${t.waiting} weight=${t.weight ?? "-"} quota=${t.quota ?? "-"}`);
      }
      if (payload.snapshot.policyConflicts.length) {
        log(`policy_conflicts=${payload.snapshot.policyConflicts.length}`);
        for (const c of payload.snapshot.policyConflicts) {
          log(`  conflict tenant=${c.tenant} existing=${JSON.stringify(c.existing)} requested=${JSON.stringify(c.requested)} at=${c.at ?? c.atMs ?? "-"}`);
        }
      }
    }
    return 0;
  } catch (err) {
    if (err?.code === "POLICY_CONFLICT") {
      // Structured, non-zero, and explicit: the declaration was refused and the
      // conflict is already recorded in the ledger for later inspection.
      const logError = deps.logError ?? ((line) => console.error(line));
      logError(
        jsonLine({
          ok: false,
          error: {
            code: "POLICY_CONFLICT",
            message: String(err.message ?? err),
            details: {
              tenant: err.tenant ?? null,
              existing: err.existing ?? null,
              requested: err.requested ?? null,
              conflict: err.conflict ?? null,
            },
          },
        }),
      );
      return 3;
    }
    throw err;
  } finally {
    if (ownsPool) await pool.end().catch(() => {});
  }
}

export async function fleetMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.logError ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseFleetArgs(Array.isArray(argv) ? argv : []);
  } catch (err) {
    logError(jsonLine(errorPayload(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    log(FLEET_USAGE);
    return flags.help ? 0 : 2;
  }
  const command = positional[0];
  try {
    if (command === "init") return await cmdInit({ flags, deps: { ...deps, log } });
    if (command === "doctor") return await cmdDoctor({ flags, deps: { ...deps, log, logError } });
    if (command === "status") return await cmdStatus({ flags, deps: { ...deps, log, logError } });
    if (command === "up") return await cmdUp({ flags, deps: { ...deps, log, logError } });
    if (command === "tenant-quota") return await cmdTenantQuota({ flags, deps: { ...deps, log, logError } });
    if (command === "node") {
      if (positional.length > 1 && positional[1] !== "up") {
        throw usageError(`未知 fleet node 子命令：${positional[1]}（仅支持 up）`);
      }
      return await cmdNode({ flags, deps: { ...deps, log, logError } });
    }
    throw usageError(`未知 fleet 子命令：${command}`);
  } catch (err) {
    logError(jsonLine(errorPayload(err)));
    return Number.isInteger(err?.exitCode) ? err.exitCode : 1;
  }
}