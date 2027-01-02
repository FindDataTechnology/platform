// ── Action Governance config loader（模式 / 绑定 / 动作目录）──────────────────────
//
// 预置模式在代码里（lib/action-governance.js）；客户/团队自定义模式、绑定和动作
// 目录从 `config/governance/`（或 FACET_GOVERNANCE_DIR）读取 JSON/YAML：
//
//   config/governance/
//     modes/*.yaml|*.json 或 modes.json/yaml      # 自定义模式（schema governance-mode/1）
//     bindings.json|yaml                          # scope -> mode 绑定（schema governance-bindings/1）
//     actions/*.yaml|*.json 或 actions.json/yaml  # Ability 动作声明（schema action-descriptor/1）
//
// 没有任何文件 = 只有预置模式 + 无绑定：不改变现有调用行为（保持 autonomous）。
// 配置坏了 fail-closed：load 返回 errors；CLI 的 decide 在存在 errors 时拒绝评估。

import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import {
  ActionGovernanceError,
  BUILTIN_GOVERNANCE_MODES,
  GOVERNANCE_BINDINGS_SCHEMA,
  normalizeActionDescriptor,
  normalizeGovernanceBindings,
  normalizeGovernanceMode,
  selectGovernanceBindings,
  selectGovernanceModes,
  validateActionDescriptor,
  validateGovernanceBindings,
  validateGovernanceMode,
} from "./action-governance.js";

export const DEFAULT_GOVERNANCE_DIR = path.resolve(process.cwd(), "config", "governance");

function readConfigFile(file) {
  const text = fs.readFileSync(file, "utf8");
  if (/\.ya?ml$/i.test(file)) return parseYaml(text);
  return JSON.parse(text);
}

function configFilesIn(dir, baseName) {
  const files = [];
  const direct = ["json", "yaml", "yml"].map((ext) => path.join(dir, `${baseName}.${ext}`)).filter((f) => fs.existsSync(f));
  files.push(...direct);
  const nested = path.join(dir, baseName);
  if (fs.existsSync(nested) && fs.statSync(nested).isDirectory()) {
    for (const name of fs.readdirSync(nested).sort()) {
      if (!/\.(json|ya?ml)$/i.test(name)) continue;
      files.push(path.join(nested, name));
    }
  }
  return files;
}

function flattenFileObjects(file, value, errors, key) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object" && Array.isArray(value[key])) return value[key];
  if (value && typeof value === "object") return [value];
  errors.push({ file, path: "", message: "配置文件必须包含对象或数组" });
  return [];
}

function loadModeFiles(file, value, errors) {
  const out = [];
  for (const raw of flattenFileObjects(file, value, errors, "modes")) {
    const check = validateGovernanceMode(raw);
    if (!check.ok) {
      for (const err of check.errors) errors.push({ file, ...err });
      continue;
    }
    out.push(normalizeGovernanceMode(raw));
  }
  return out;
}

function loadBindingFiles(file, value, errors) {
  if (Array.isArray(value)) value = { schema: GOVERNANCE_BINDINGS_SCHEMA, bindings: value };
  const check = validateGovernanceBindings(value);
  if (!check.ok) {
    for (const err of check.errors) errors.push({ file, ...err });
    return null;
  }
  return normalizeGovernanceBindings(value);
}

function loadActionFiles(file, value, errors) {
  const out = [];
  const rawList = Array.isArray(value) && value.every((v) => v && typeof v === "object" && v.schema === "action-descriptor/1")
    ? value
    : flattenFileObjects(file, value, errors, "actions");
  for (const raw of rawList) {
    const check = validateActionDescriptor(raw);
    if (!check.ok) {
      for (const err of check.errors) errors.push({ file, ...err });
      continue;
    }
    out.push(normalizeActionDescriptor(raw));
  }
  return out;
}

/**
 * Load built-in modes plus custom config from `config/governance` (or `dir`).
 * Never throws on bad files: returns `.errors` and callers fail closed.
 */
export function loadGovernanceConfig({ dir = null, env = process.env } = {}) {
  const configDir = dir
    ? path.resolve(dir)
    : env?.FACET_GOVERNANCE_DIR
      ? path.resolve(env.FACET_GOVERNANCE_DIR)
      : DEFAULT_GOVERNANCE_DIR;
  const errors = [];
  const modes = BUILTIN_GOVERNANCE_MODES.map((mode) => normalizeGovernanceMode(mode));
  const modeIds = new Map();
  for (const mode of modes) {
    modeIds.set(mode.id, mode);
    for (const alias of mode.aliases ?? []) modeIds.set(alias, mode);
  }

  if (fs.existsSync(configDir) && fs.statSync(configDir).isDirectory()) {
    for (const file of configFilesIn(configDir, "modes")) {
      let parsed;
      try {
        parsed = readConfigFile(file);
      } catch (err) {
        errors.push({ file, path: "", message: `解析失败：${err?.message ?? err}` });
        continue;
      }
      for (const mode of loadModeFiles(file, parsed, errors)) {
        if (modeIds.has(mode.id)) {
          errors.push({ file, path: "id", message: `模式 id 与已有模式/别名冲突：${mode.id}` });
          continue;
        }
        for (const alias of mode.aliases ?? []) {
          if (modeIds.has(alias)) {
            errors.push({ file, path: "aliases", message: `别名与已有模式/别名冲突：${alias}` });
          }
        }
        modes.push(mode);
        modeIds.set(mode.id, mode);
        for (const alias of mode.aliases ?? []) modeIds.set(alias, mode);
      }
    }
  }

  let bindings = [];
  const bindingsFile = env?.FACET_GOVERNANCE_BINDINGS_FILE
    ? path.resolve(env.FACET_GOVERNANCE_BINDINGS_FILE)
    : null;
  const bindingFiles = bindingsFile ? [bindingsFile] : configFilesIn(configDir, "bindings");
  for (const file of bindingFiles) {
    if (!fs.existsSync(file)) {
      errors.push({ file, path: "", message: "bindings 文件不存在" });
      continue;
    }
    let parsed;
    try {
      parsed = readConfigFile(file);
    } catch (err) {
      errors.push({ file, path: "", message: `解析失败：${err?.message ?? err}` });
      continue;
    }
    const loaded = loadBindingFiles(file, parsed, errors);
    if (loaded) bindings = bindings.concat(loaded.bindings);
  }

  const actions = [];
  if (fs.existsSync(configDir) && fs.statSync(configDir).isDirectory()) {
    for (const file of configFilesIn(configDir, "actions")) {
      let parsed;
      try {
        parsed = readConfigFile(file);
      } catch (err) {
        errors.push({ file, path: "", message: `解析失败：${err?.message ?? err}` });
        continue;
      }
      actions.push(...loadActionFiles(file, parsed, errors));
    }
  }

  return {
    ok: errors.length === 0,
    dir: configDir,
    modes,
    modeIds,
    bindings,
    actions,
    errors,
  };
}

export function findGovernanceMode(config, id) {
  const key = String(id ?? "").trim();
  const found = config.modeIds?.get(key) ?? config.modes?.find((m) => m.id === key || (m.aliases ?? []).includes(key));
  if (!found) throw new ActionGovernanceError("GOVERNANCE_MODE_UNKNOWN", `未知 governance 模式：${key || "(空)"}`);
  return found;
}

/**
 * Resolve modes for one call: explicit ids win; otherwise bindings matching
 * context; no binding = [] (autonomous / keep current behavior).
 */
export function resolveGovernanceModes({ config, modeIds = [], context = {} } = {}) {
  if (!config || !config.ok) {
    throw new ActionGovernanceError("GOVERNANCE_CONFIG_INVALID", "governance 配置有错误，拒绝评估", config?.errors ?? []);
  }
  const explicit = Array.isArray(modeIds) ? modeIds.map((id) => String(id).trim()).filter(Boolean) : [];
  if (explicit.length) {
    const modes = [];
    for (const id of explicit) {
      const mode = findGovernanceMode(config, id);
      if (!modes.some((m) => m.id === mode.id)) modes.push(mode);
    }
    return { modes, bindingIds: [], explicit: true };
  }
  const selected = selectGovernanceModes({ modes: config.modes, bindings: config.bindings, context });
  const matchedBindings = selectGovernanceBindings(config.bindings, context);
  const bindingIds = matchedBindings
    .filter((binding) => selected.some((mode) => mode.id === binding.mode))
    .map((binding) => binding.id);
  return { modes: selected, bindingIds, explicit: false };
}

export function findActionDescriptor(config, action) {
  if (!config || !Array.isArray(config.actions)) return null;
  const key = String(action ?? "").trim();
  return config.actions.find((item) => item.action === key) ?? null;
}
