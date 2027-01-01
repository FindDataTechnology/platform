// ── FACET Fleet config (facet-fleet/1) ───────────────────────────────────────
//
// One declarative file for a cross-machine Goal Loop deployment:
//
//   controller ── drives active goals, integrates node delivery, verifies,
//                 advances rounds (the long-lived job `goal-driver.sh` did)
//   node       ── claims work from the shared ledger, runs the ACP harness in
//                 a project workspace, pushes a delivery branch (the long-lived
//                 `work up` job with per-machine env / scripts)
//
// The same file may describe both roles, or only one (a controller config on
// the control host, a node config on each worker). Relative paths resolve
// against the config file's directory so a directory can be copied as a unit.
// Mapping helpers produce the existing FACET_* env keys consumed by the
// Goal Loop runtime and work kernel — config is a front door, not a second
// configuration system.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const FLEET_CONFIG_SCHEMA = "facet-fleet/1";
export const DEFAULT_FLEET_CONTROLLER_POLL_MS = 15_000;
export const DEFAULT_FLEET_CONTROLLER_MAX_STEPS = 12;
export const DEFAULT_FLEET_NODE_INTERVAL_MS = 30_000;

function nonEmpty(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function configError(code, message, details = {}) {
  return Object.assign(new Error(message), { code, details });
}

function isAbsolutePathLike(value) {
  return path.isAbsolute(value) || /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

function resolveConfigPath(baseDir, value) {
  const p = nonEmpty(value);
  if (!p) return null;
  return isAbsolutePathLike(p) ? p : path.resolve(baseDir, p);
}

function intField(value, field, { min = 1, max = Number.MAX_SAFE_INTEGER, fallback = null } = {}) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw configError("FLEET_CONFIG_INVALID", `${field} 必须是 ${min}..${max} 的整数`, { field, value });
  }
  return n;
}

function boolField(value, field) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "boolean") {
    throw configError("FLEET_CONFIG_INVALID", `${field} 必须是 boolean`, { field, value });
  }
  return value;
}

function stringField(value, field) {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") {
    throw configError("FLEET_CONFIG_INVALID", `${field} 必须是字符串`, { field, value });
  }
  return nonEmpty(value);
}

function stringList(value, field) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    throw configError("FLEET_CONFIG_INVALID", `${field} 必须是字符串数组`, { field, value });
  }
  const list = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw configError("FLEET_CONFIG_INVALID", `${field} 只能是字符串数组`, { field, value: item });
    }
    const trimmed = item.trim();
    if (trimmed) list.push(trimmed);
  }
  return [...new Set(list)];
}

function projectMap(value, field, baseDir) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    throw configError("FLEET_CONFIG_INVALID", `${field} 必须是 project id → 路径的对象`, { field });
  }
  const out = {};
  for (const [rawId, rawDir] of Object.entries(value)) {
    const id = String(rawId ?? "").trim();
    if (!id || typeof rawDir !== "string" || !rawDir.trim()) {
      throw configError("FLEET_CONFIG_INVALID", `${field}.${rawId} 必须是非空路径字符串`, { field: `${field}.${rawId}` });
    }
    out[id] = resolveConfigPath(baseDir, rawDir);
  }
  return out;
}

function normalizeGitDelivery(value, field, { mode }) {
  if (value === undefined || value === null) return {};
  if (!isPlainObject(value)) {
    throw configError("FLEET_CONFIG_INVALID", `${field} 必须是对象`, { field });
  }
  const out = {};
  const remote = stringField(value.remote, `${field}.remote`);
  if (remote) out.remote = remote;
  const baseRef = stringField(value.baseRef, `${field}.baseRef`);
  if (baseRef) out.baseRef = baseRef;
  const branchPrefix = stringField(value.branchPrefix, `${field}.branchPrefix`);
  if (branchPrefix) out.branchPrefix = branchPrefix;
  if (mode === "controller") {
    const required = boolField(value.required, `${field}.required`);
    if (required !== undefined) out.required = required;
  } else {
    const enabled = boolField(value.enabled, `${field}.enabled`);
    if (enabled !== undefined) out.enabled = enabled;
    const reset = boolField(value.reset, `${field}.reset`);
    if (reset !== undefined) out.reset = reset;
    if (value.timeoutMs !== undefined && value.timeoutMs !== null) {
      out.timeoutMs = intField(value.timeoutMs, `${field}.timeoutMs`, { min: 1000, max: 3_600_000 });
    }
  }
  return out;
}

/**
 * Normalize and validate a facet-fleet/1 document. Relative repo/packs/
 * project paths resolve against `baseDir` (the config file's directory).
 */
export function normalizeFleetConfig(raw, { baseDir = process.cwd() } = {}) {
  if (!isPlainObject(raw)) {
    throw configError("FLEET_CONFIG_INVALID", "fleet config 必须是 JSON 对象");
  }
  if (raw.schema !== FLEET_CONFIG_SCHEMA) {
    throw configError("FLEET_CONFIG_INVALID", `fleet config schema 必须是 '${FLEET_CONFIG_SCHEMA}'`, {
      field: "schema",
      expected: FLEET_CONFIG_SCHEMA,
      actual: raw.schema ?? null,
    });
  }
  const config = { schema: FLEET_CONFIG_SCHEMA };
  if (raw.controller !== undefined) {
    if (!isPlainObject(raw.controller)) {
      throw configError("FLEET_CONFIG_INVALID", "controller 必须是对象", { field: "controller" });
    }
    const c = raw.controller;
    config.controller = {
      goalUrl: stringField(c.goalUrl, "controller.goalUrl"),
      workUrl: stringField(c.workUrl, "controller.workUrl"),
      repo: resolveConfigPath(baseDir, stringField(c.repo, "controller.repo")),
      packsDir: resolveConfigPath(baseDir, stringField(c.packsDir, "controller.packsDir")),
      space: stringField(c.space, "controller.space"),
      project: stringField(c.project, "controller.project"),
      node: stringField(c.node, "controller.node"),
      role: stringField(c.role, "controller.role"),
      harness: stringField(c.harness, "controller.harness"),
      pollMs: intField(c.pollMs, "controller.pollMs", { min: 10, max: 3_600_000, fallback: DEFAULT_FLEET_CONTROLLER_POLL_MS }),
      maxSteps: intField(c.maxSteps, "controller.maxSteps", { min: 1, max: 100, fallback: DEFAULT_FLEET_CONTROLLER_MAX_STEPS }),
      gitDelivery: normalizeGitDelivery(c.gitDelivery, "controller.gitDelivery", { mode: "controller" }),
    };
  }
  if (raw.node !== undefined) {
    if (!isPlainObject(raw.node)) {
      throw configError("FLEET_CONFIG_INVALID", "node 必须是对象", { field: "node" });
    }
    const n = raw.node;
    config.node = {
      workUrl: stringField(n.workUrl, "node.workUrl"),
      node: stringField(n.node, "node.node"),
      space: stringField(n.space, "node.space"),
      capabilities: stringList(n.capabilities, "node.capabilities"),
      projects: projectMap(n.projects, "node.projects", baseDir),
      harness: stringField(n.harness, "node.harness"),
      acpSpec: n.acpSpec === undefined || n.acpSpec === null
        ? null
        : typeof n.acpSpec === "string"
          ? n.acpSpec
          : isPlainObject(n.acpSpec)
            ? n.acpSpec
            : (() => { throw configError("FLEET_CONFIG_INVALID", "node.acpSpec 必须是字符串或对象", { field: "node.acpSpec" }); })(),
      intervalMs: intField(n.intervalMs, "node.intervalMs", { min: 100, max: 3_600_000, fallback: DEFAULT_FLEET_NODE_INTERVAL_MS }),
      tickTtlMs: intField(n.tickTtlMs, "node.tickTtlMs", { min: 1000, max: 86_400_000, fallback: null }),
      taskTtlMs: intField(n.taskTtlMs, "node.taskTtlMs", { min: 1000, max: 86_400_000, fallback: null }),
      nodeStaleMs: intField(n.nodeStaleMs, "node.nodeStaleMs", { min: 1000, max: 86_400_000, fallback: null }),
      gitDelivery: normalizeGitDelivery(n.gitDelivery, "node.gitDelivery", { mode: "node" }),
    };
  }
  if (!config.controller && !config.node) {
    throw configError("FLEET_CONFIG_INVALID", "fleet config 至少需要 controller 或 node 段", { field: "controller|node" });
  }
  return config;
}

/** Template written by `facet fleet init`; values are placeholders to edit. */
export function fleetConfigTemplate() {
  return {
    schema: FLEET_CONFIG_SCHEMA,
    controller: {
      goalUrl: "postgres://user@127.0.0.1:5432/facet",
      workUrl: "postgres://user@127.0.0.1:5432/facet_work?schema=fleet",
      repo: "/path/to/central-clone",
      packsDir: "",
      space: "tide",
      project: "facet",
      pollMs: DEFAULT_FLEET_CONTROLLER_POLL_MS,
      maxSteps: DEFAULT_FLEET_CONTROLLER_MAX_STEPS,
      gitDelivery: {
        remote: "http://127.0.0.1:19418/fleet-sandbox.git",
        required: true,
        branchPrefix: "facet-work/",
        baseRef: "main",
      },
    },
    node: {
      workUrl: "postgres://user@127.0.0.1:5432/facet_work?schema=fleet",
      node: "node-1",
      space: "tide",
      capabilities: ["linux", "harness"],
      projects: { facet: "/path/to/workspace" },
      harness: "",
      acpSpec: "",
      intervalMs: DEFAULT_FLEET_NODE_INTERVAL_MS,
      tickTtlMs: 60_000,
      taskTtlMs: 300_000,
      gitDelivery: {
        enabled: true,
        remote: "http://127.0.0.1:19418/fleet-sandbox.git",
        baseRef: "main",
        branchPrefix: "facet-work/",
      },
    },
  };
}

/** Resolve the config path: --config > FACET_FLEET_CONFIG > <root>/fleet.json. */
export function resolveFleetConfigPath({ flags = {}, env = process.env, home = os.homedir() } = {}) {
  const explicit = nonEmpty(flags.config);
  if (explicit) return path.resolve(explicit);
  const fromEnv = nonEmpty(env?.FACET_FLEET_CONFIG);
  if (fromEnv) return path.resolve(fromEnv);
  const root = nonEmpty(env?.FACET_ROOT) ?? path.join(home, ".facet");
  return path.resolve(root, "fleet.json");
}

/** Read + validate a config file. Missing files fail with an actionable error. */
export function loadFleetConfig({ file = null, flags = {}, env = process.env, home = os.homedir() } = {}) {
  const configFile = file ? path.resolve(file) : resolveFleetConfigPath({ flags, env, home });
  let text;
  try {
    text = fs.readFileSync(configFile, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      throw configError("FLEET_CONFIG_NOT_FOUND", `fleet config 不存在：${configFile}；先运行 facet fleet init --file <path>`, { file: configFile });
    }
    throw configError("FLEET_CONFIG_READ_FAILED", `读取 fleet config 失败：${err?.message || err}`, { file: configFile });
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw configError("FLEET_CONFIG_INVALID", `fleet config 不是合法 JSON：${err?.message || err}`, { file: configFile });
  }
  const config = normalizeFleetConfig(raw, { baseDir: path.dirname(configFile) });
  return { file: configFile, baseDir: path.dirname(configFile), config };
}

function put(env, key, value) {
  if (value === undefined || value === null || value === "") return;
  env[key] = Array.isArray(value) ? value.join(",") : (typeof value === "string" ? value : JSON.stringify(value));
}

/**
 * Env overlay for a controller process: maps controller config onto the
 * existing FACET_* keys, leaving unrelated environment untouched. Config
 * values win when present so one file is the source of truth; omit a field
 * to let the ambient environment/secrets supply it.
 */
export function controllerEnv(config, baseEnv = process.env) {
  const env = { ...baseEnv };
  const c = config?.controller;
  if (!c) return env;
  put(env, "FACET_GOAL_DATABASE_URL", c.goalUrl);
  put(env, "FACET_WORK_STORE_URL", c.workUrl);
  put(env, "FACET_PACKS_DIR", c.packsDir);
  put(env, "FACET_WORK_SPACE", c.space);
  const git = c.gitDelivery ?? {};
  if (git.remote) {
    put(env, "FACET_GOAL_DELIVERY_REMOTE", git.remote);
    put(env, "FACET_WORK_GIT_REMOTE", git.remote);
  }
  if (git.required !== undefined) put(env, "FACET_GOAL_DELIVERY_REQUIRED", git.required ? "1" : "0");
  put(env, "FACET_WORK_GIT_BRANCH_PREFIX", git.branchPrefix);
  put(env, "FACET_WORK_GIT_BASE_REF", git.baseRef);
  return env;
}

/** Env overlay for a node process running `facet work up`. */
export function nodeEnv(config, baseEnv = process.env) {
  const env = { ...baseEnv };
  const n = config?.node;
  if (!n) return env;
  put(env, "FACET_WORK_STORE_URL", n.workUrl);
  put(env, "FACET_WORK_NODE", n.node);
  put(env, "FACET_WORK_SPACE", n.space);
  if (Array.isArray(n.capabilities) && n.capabilities.length) put(env, "FACET_WORK_CAPABILITIES", n.capabilities);
  if (isPlainObject(n.projects) && Object.keys(n.projects).length) put(env, "FACET_WORK_PROJECTS", n.projects);
  if (n.acpSpec !== null && n.acpSpec !== undefined && n.acpSpec !== "") {
    put(env, "FACET_WORK_ACP_SPEC", n.acpSpec);
  }
  put(env, "FACET_WORK_TICK_MS", n.intervalMs);
  put(env, "FACET_WORK_TICK_TTL_MS", n.tickTtlMs);
  put(env, "FACET_WORK_TASK_TTL_MS", n.taskTtlMs);
  const git = n.gitDelivery ?? {};
  if (git.enabled !== undefined) put(env, "FACET_WORK_GIT_DELIVERY", git.enabled ? "1" : "0");
  if (git.remote) put(env, "FACET_WORK_GIT_REMOTE", git.remote);
  if (git.baseRef) put(env, "FACET_WORK_GIT_BASE_REF", git.baseRef);
  if (git.branchPrefix) put(env, "FACET_WORK_GIT_BRANCH_PREFIX", git.branchPrefix);
  if (git.reset !== undefined) put(env, "FACET_WORK_GIT_RESET", git.reset === false ? "0" : "1");
  if (git.timeoutMs !== undefined) put(env, "FACET_WORK_GIT_TIMEOUT_MS", git.timeoutMs);
  return env;
}

/** Hide the password portion before a URL is printed in doctor/status output. */
export function redactUrl(value) {
  if (typeof value !== "string" || !value.trim()) return value;
  try {
    const parsed = new URL(value);
    if (parsed.password) {
      parsed.password = "***";
      return parsed.toString();
    }
    return value;
  } catch {
    return value.replace(/:\/\/([^:/@]+):[^@]+@/, "://$1:***@");
  }
}