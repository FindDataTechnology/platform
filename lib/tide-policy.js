// lib/tide-policy.js —— Tide 调度策略配置（tide-policy/v1）：内置默认 + 分层覆盖 + profile。
//
// 设计稿：docs/tide-change-batch-design.md（change 事务化）§「配置分层」。
// 边界：可配置的只有**调度策略**（批内并行、合并队列、rework 配额）；验收命令、
// 文件白名单校验、CI/契约 gate、eval-delta 等质量闸门不在配置面内。
//
// 分层（后者覆盖前者）：
//   1. DEFAULT_POLICY（本文件内置，随代码走）
//   2. 全局本机：$FACET_HOME/tide-policy.json（默认 ~/.facet/tide-policy.json）
//   3. 仓库：<repo>/.tide/policy.json（可带 "profile": "<name>" 选具名 profile）
//   4. 显式 profile（blueprint / 调用方传 profile）
//   5. change 级覆盖：只允许 CHANGE_OVERRIDE_KEYS 白名单
//
// 解析永不抛错：非法/未知字段记 warning 并回退上一层（fail-open），泵不因配置坏掉。
// 生效配置的 policySha（canonical JSON 的 sha256 前 12 位）写进 claim 事件 / eval 快照，
// 方便按配置切 cohort 对比。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

export const POLICY_SCHEMA = "tide-policy/v1";

export const DEFAULT_POLICY = Object.freeze({
  version: 1,
  batch: Object.freeze({
    maxConcurrentCardsPerChange: 3,
    conflictPolicy: "serialize",
    maxCardsTotal: 8,
    hardMaxCardsTotal: 16,
    maxAgeHours: 48,
  }),
  mergeQueue: Object.freeze({
    mode: "merge-train",
    trainBatchSize: 3,
    previewTimeoutMin: 30,
    pinGreenBaseline: true,
    maxAttemptsBeforeBlocked: 2,
  }),
  rework: Object.freeze({
    priorityBoost: 200,
    maxReworkRounds: 3,
  }),
});

export const POLICY_RULES = Object.freeze({
  "batch.maxConcurrentCardsPerChange": { type: "int", min: 1, max: 16 },
  "batch.conflictPolicy": { type: "enum", values: ["serialize", "merge-card"] },
  "batch.maxCardsTotal": { type: "int", min: 1, max: 256 },
  "batch.hardMaxCardsTotal": { type: "int", min: 1, max: 512 },
  "batch.maxAgeHours": { type: "num", min: 1, max: 720 },
  "mergeQueue.mode": { type: "enum", values: ["merge-train", "per-change"] },
  "mergeQueue.trainBatchSize": { type: "int", min: 1, max: 16 },
  "mergeQueue.previewTimeoutMin": { type: "int", min: 5, max: 240 },
  "mergeQueue.pinGreenBaseline": { type: "bool" },
  "mergeQueue.maxAttemptsBeforeBlocked": { type: "int", min: 1, max: 10 },
  "rework.priorityBoost": { type: "int", min: 0, max: 1000 },
  "rework.maxReworkRounds": { type: "int", min: 1, max: 20 },
});

// change 级只能改批的大小/并发这类「这批多大」的旋钮，不能改队列/质检策略。
export const CHANGE_OVERRIDE_KEYS = Object.freeze([
  "batch.maxConcurrentCardsPerChange",
  "batch.maxCardsTotal",
  "batch.hardMaxCardsTotal",
  "batch.maxAgeHours",
]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function clone(v) {
  return JSON.parse(JSON.stringify(v));
}

function setDotted(obj, key, value) {
  const parts = key.split(".");
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i += 1) {
    if (!isPlainObject(cur[parts[i]])) cur[parts[i]] = {};
    cur = cur[parts[i]];
  }
  cur[parts[parts.length - 1]] = value;
}

function flattenPatch(obj, prefix = "", out = {}) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isPlainObject(v)) flattenPatch(v, key, out);
    else out[key] = v;
  }
  return out;
}

function coerceValid(rule, value) {
  if (!rule) return undefined;
  if (rule.type === "int") {
    if (typeof value !== "number" || !Number.isInteger(value)) return undefined;
    if (value < rule.min || value > rule.max) return undefined;
    return value;
  }
  if (rule.type === "num") {
    if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
    if (value < rule.min || value > rule.max) return undefined;
    return value;
  }
  if (rule.type === "bool") return typeof value === "boolean" ? value : undefined;
  if (rule.type === "enum") return typeof value === "string" && rule.values.includes(value) ? value : undefined;
  return undefined;
}

/** 把一层原始 JSON 归一化为 dotted-key patch；非法字段丢弃并记 warning（不抛）。 */
export function normalizePolicyPatch(raw, { source = "policy", warnings = [] } = {}) {
  const patch = {};
  if (raw == null) return patch;
  if (!isPlainObject(raw)) {
    warnings.push(`${source}: policy is not an object — ignored`);
    return patch;
  }
  const { profiles: _profiles, profile: _profile, ...rest } = raw;
  const flat = flattenPatch(rest);
  for (const [key, value] of Object.entries(flat)) {
    if (key === "version") continue;
    const rule = POLICY_RULES[key];
    if (!rule) {
      warnings.push(`${source}: unknown key '${key}' ignored`);
      continue;
    }
    const ok = coerceValid(rule, value);
    if (ok === undefined) {
      warnings.push(`${source}: invalid ${key}=${JSON.stringify(value)} — fallback to previous layer`);
      continue;
    }
    patch[key] = ok;
  }
  return patch;
}

function sortedDeep(v) {
  if (Array.isArray(v)) return v.map(sortedDeep);
  if (isPlainObject(v)) {
    return Object.keys(v).sort().reduce((out, k) => { out[k] = sortedDeep(v[k]); return out; }, {});
  }
  return v;
}

export function canonicalPolicyJson(config) {
  return JSON.stringify(sortedDeep(config));
}

export function policyShaOf(config) {
  return crypto.createHash("sha256").update(canonicalPolicyJson(config)).digest("hex").slice(0, 12);
}

function defaultGlobalPolicyFile(env, home) {
  const facetHome = (env && env.FACET_HOME) || path.join(home || os.homedir(), ".facet");
  return path.join(facetHome, "tide-policy.json");
}

/** Does the repo's policy file declare a profile with this exact name? */
function repoProfileExists(repoDir, profile) {
  if (!repoDir || !profile) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(repoDir, ".tide", "policy.json"), "utf8"));
    return Boolean(raw && typeof raw === "object" && raw.profiles && typeof raw.profiles === "object"
      && Object.hasOwn(raw.profiles, profile));
  } catch {
    return false;
  }
}

/**
 * 同 change 并发策略（tide-intra-change-parallel）的唯一读面。
 *
 * 选卡与 claim 两处都读这一份：上限来自 `batch.maxConcurrentCardsPerChange`
 * （默认 3），冲突处置来自 `batch.conflictPolicy`（默认 serialize）。
 * change 级 override 可以是 `{batch: {…}}`，也可以直接给 batch 对象
 * （`{maxConcurrentCardsPerChange: 2}`），归一后走同一个白名单校验。
 *
 * 注意：tide-policy 的 change override 白名单里**没有** conflictPolicy；
 * 这里不假装它生效——`overrideRejected` 会把被拒字段点名。
 */
export function resolveChangeBatchPolicy({
  repoDir = null,
  changeId = null,
  changeOverride = null,
  env = process.env,
  home = os.homedir(),
  globalFile = null,
} = {}) {
  const override = isPlainObject(changeOverride) ? changeOverride : null;
  const normalized = override
    ? (isPlainObject(override.batch)
      ? override
      : { batch: override })
    : null;
  // Change-level override, without inventing a second config format: a repo may
  // declare `profiles: { "<changeId>": { batch: {...} } }`; that profile wins
  // over the repo's own `profile` selector ONLY when the change id matches.
  // A change with no profile keeps the repo selector exactly as it was.
  const profile = repoProfileExists(repoDir, changeId) ? String(changeId) : null;
  const res = loadEffectivePolicy({ repoDir, profile, changeOverride: normalized, env, home, globalFile });
  const rejected = [];
  if (override) {
    if (Object.hasOwn(override, "conflictPolicy")) rejected.push("conflictPolicy");
    if (isPlainObject(override.batch) && Object.hasOwn(override.batch, "conflictPolicy")) {
      rejected.push("batch.conflictPolicy");
    }
  }
  return {
    maxConcurrentCardsPerChange: res.config.batch.maxConcurrentCardsPerChange,
    conflictPolicy: res.config.batch.conflictPolicy,
    policySha: res.policySha,
    warnings: res.warnings,
    overrideRejected: rejected,
    sources: res.sources,
    profile: res.profile,
  };
}

/**
 * 解析生效配置。
 * @param {object} opts
 * @param {string|null} [opts.repoDir]      仓库工作树（读 <repo>/.tide/policy.json）
 * @param {string|null} [opts.profile]      显式 profile（blueprint/调用方）
 * @param {object|null} [opts.changeOverride] change 级覆盖（只允许 CHANGE_OVERRIDE_KEYS）
 * @param {object}      [opts.env]
 * @param {string}      [opts.home]
 * @param {string|null} [opts.globalFile]   覆盖全局文件路径（测试/巡检用）
 * @returns {{schema:string, config:object, policySha:string, profile:string|null, sources:Array, warnings:string[]}}
 */
export function loadEffectivePolicy({
  repoDir = null,
  profile = null,
  changeOverride = null,
  env = process.env,
  home = os.homedir(),
  globalFile = null,
} = {}) {
  const warnings = [];
  const sources = [];
  const config = clone(DEFAULT_POLICY);
  const profiles = {};

  const absorbFile = (file, label) => {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (e) {
      if (e?.code !== "ENOENT") {
        warnings.push(`${label}: ${file} unreadable or invalid JSON (${e?.message ?? e}) — ignored`);
        sources.push({ label, file, ok: false });
      }
      return null;
    }
    sources.push({ label, file, ok: true });
    if (!isPlainObject(raw)) {
      warnings.push(`${label}: ${file} is not a JSON object — ignored`);
      return null;
    }
    if (isPlainObject(raw.profiles)) {
      for (const [name, p] of Object.entries(raw.profiles)) {
        if (isPlainObject(p)) profiles[name] = { raw: p, source: label };
      }
    }
    const patch = normalizePolicyPatch(raw, { source: label, warnings });
    for (const [k, v] of Object.entries(patch)) setDotted(config, k, v);
    return raw;
  };

  absorbFile(globalFile ?? defaultGlobalPolicyFile(env, home), "global");

  let repoSelector = null;
  if (repoDir) {
    const repoFile = path.join(repoDir, ".tide", "policy.json");
    const raw = absorbFile(repoFile, "repo");
    if (raw && typeof raw.profile === "string" && raw.profile.trim()) repoSelector = raw.profile.trim();
  }

  const wantedProfile = (profile && String(profile).trim()) || repoSelector || null;
  let usedProfile = null;
  if (wantedProfile) {
    if (profiles[wantedProfile]) {
      const patch = normalizePolicyPatch(profiles[wantedProfile].raw, { source: `profile:${wantedProfile}`, warnings });
      for (const [k, v] of Object.entries(patch)) setDotted(config, k, v);
      usedProfile = wantedProfile;
    } else {
      warnings.push(`profile '${wantedProfile}' not found — using base config`);
    }
  }

  if (changeOverride && isPlainObject(changeOverride)) {
    const flat = flattenPatch(changeOverride);
    for (const [key, value] of Object.entries(flat)) {
      if (!CHANGE_OVERRIDE_KEYS.includes(key)) {
        warnings.push(`change override '${key}' not allowed — ignored`);
        continue;
      }
      const ok = coerceValid(POLICY_RULES[key], value);
      if (ok === undefined) {
        warnings.push(`change override invalid ${key}=${JSON.stringify(value)} — ignored`);
        continue;
      }
      setDotted(config, key, ok);
    }
  }

  if (config.batch.hardMaxCardsTotal < config.batch.maxCardsTotal) {
    warnings.push(`batch.hardMaxCardsTotal (${config.batch.hardMaxCardsTotal}) < maxCardsTotal (${config.batch.maxCardsTotal}) — clamped up`);
    config.batch.hardMaxCardsTotal = config.batch.maxCardsTotal;
  }

  return {
    schema: POLICY_SCHEMA,
    config,
    policySha: policyShaOf(config),
    profile: usedProfile,
    sources,
    warnings,
  };
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const argv = process.argv.slice(2);
  const pick = (name) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] ?? null : null;
  };
  const res = loadEffectivePolicy({
    repoDir: pick("repo") || process.cwd(),
    profile: pick("profile"),
  });
  if (argv.includes("--json")) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`${res.schema} sha=${res.policySha} profile=${res.profile ?? "(none)"}`);
    console.log(canonicalPolicyJson(res.config));
    for (const w of res.warnings) console.error(`warning: ${w}`);
  }
}
