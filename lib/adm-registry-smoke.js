// ── ADM registry smoke → incremental retrain ──────────────────────────────
//
// Story us-adm-incremental-retrain (blueprint: ability-decision-model):
// ability 变更 → 冒烟 → 重训（replay + KL）→ 评测门 → 生效
//
//   1. packs capability atoms 变化 ⇒ registryDigestOf() 变（全字段摘要）；
//   2. 巡检（runAdmRegistryPatrol）或 `facet adm registry diff` 触发 registry
//      diff：比较上次观测的 registry 与当前 registry，列出 added / removed /
//      changed atoms；
//   3. 变了就先跑 50–100 条固定 probe（lib/adm-smoke-probes.json）重放：
//      同一批 goal 在当前 registry atoms 上重新装配，期望 capability 仍被选
//      中；基线取上一版 registry 快照（work 台账 kind=catalog）上的同批重放
//      （没有快照时回退到 registry-state.json 的 baselineScore；都没有则本次
//      建立基线，绝不凭空报掉点）；
//   4. 掉点（baseline − current）超过阈值才派生一张重训 work 卡：
//        dataset  = adm-retrain-dataset/1，replayRatio ∈ [0.2, 0.3] 分层 replay
//        klAnchor = adm-kl-anchor/1（父适配器 + coefficient/temperature）
//        卡里同时带 parentAdapterId 与 trainingWindow；
//   5. 重训产出的新适配器由 registerRetrainedAdapter 落盘并过 eval gate：
//        未过 gate → 记录 status=candidate，active 指针文件一个字节都不动；
//        过了 gate → 才把 active 指针指到新适配器；新旧适配器都保留，
//        新适配器记录 parentAdapterId 与 trainingWindow。
//
// Discipline:
//   · 默认关闭巡逻：<root>/adm/registry-patrol.json 不存在或 enabled=false 时
//     patrol 立即返回 action=disabled，不读 work store、不写任何文件；
//   · 固定 probe 数硬约束 50–100；replayRatio 硬约束 [0.20, 0.30]；
//   · 重训卡与状态文件都用确定性内容 + 原子写，重跑不产生重复卡。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  normalizeRegistryAtoms,
  registryDigestOf,
  resolveCapabilitySet,
} from "../packages/facet-kernel/src/capability-assembly.js";
import { catalogFromPacksDir } from "./capability-catalog.js";
import { findCatalogSnapshot } from "./capability-assembly-service.js";
import { createWorkEngine, validateRunCard } from "../packages/facet-kernel/src/work.js";
import { createWorkStore } from "../packages/facet-kernel/src/work-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const ADM_PROBE_SET_SCHEMA = "adm-probe-set/1";
export const ADM_PROBE_REPLAY_SCHEMA = "adm-probe-replay/1";
export const ADM_REGISTRY_DIFF_SCHEMA = "adm-registry-diff/1";
export const ADM_REGISTRY_STATE_SCHEMA = "adm-registry-state/1";
export const ADM_ADAPTER_SCHEMA = "adm-adapter/1";
export const ADM_ACTIVE_ADAPTER_SCHEMA = "adm-active-adapter/1";
export const ADM_TRAINING_WINDOW_SCHEMA = "adm-training-window/1";
export const ADM_EVAL_SCHEMA = "adm-eval/1";
export const ADM_EVAL_GATE_SCHEMA = "adm-eval-gate/1";
export const ADM_RETRAIN_CARD_SCHEMA = "adm-retrain-dataset/1";
export const ADM_RETRAIN_KL_ANCHOR_SCHEMA = "adm-kl-anchor/1";
export const ADM_REGISTRY_PATROL_SCHEMA = "adm-registry-patrol/1";
export const ADM_REGISTRY_PATROL_POLICY_SCHEMA = "adm-registry-patrol-policy/1";
export const ADM_REGISTRY_PATROL_STATE_SCHEMA = "adm-registry-patrol-state/1";
export const ADM_ADAPTER_AUDIT_SCHEMA = "adm-adapter-audit/1";
export const ADM_ADAPTER_PROMOTE_SCHEMA = "adm-adapter-promote/1";
export const ADM_ADAPTER_ROLLBACK_SCHEMA = "adm-adapter-rollback/1";

export const ADM_ADAPTER_STAGES = Object.freeze(["candidate", "shadow", "canary", "active"]);
export const ADM_ADAPTER_PROMOTE_STAGES = Object.freeze(["shadow", "canary", "active"]);
export const ADM_ADAPTER_STAGE_PREDECESSOR = Object.freeze({
  shadow: "candidate",
  canary: "shadow",
  active: "canary",
});

export const ADM_PROBE_COUNT_MIN = 50;
export const ADM_PROBE_COUNT_MAX = 100;
export const ADM_DEFAULT_DROP_THRESHOLD = 0.05;
export const ADM_REPLAY_RATIO_MIN = 0.2;
export const ADM_REPLAY_RATIO_MAX = 0.3;
export const ADM_DEFAULT_REPLAY_RATIO = 0.25;
export const ADM_DEFAULT_KL_COEFFICIENT = 0.5;
export const ADM_DEFAULT_KL_TEMPERATURE = 2.0;
export const ADM_DEFAULT_EVAL_MIN_SCORE = 0.8;
export const ADM_DEFAULT_EVAL_MAX_DROP = 0.05;
export const ADM_DEFAULT_PATROL_INTERVAL_MS = 10 * 60 * 1000;
export const ADM_REPLAY_BUDGET = Object.freeze({ maxTokens: 16_000 });
export const ADM_REPLAY_MAX_OPTIONAL = 8;

const REGISTRY_ATOM_FIELDS = Object.freeze([
  "pack",
  "localId",
  "kind",
  "ref",
  "summary",
  "provides",
  "triggers",
  "requires",
  "roles",
  "permissions",
  "verifiers",
  "cost",
  "origin",
]);

const ADAPTER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function admError(code, message, details = null) {
  return Object.assign(new Error(message), { code, ...(details ? { details } : {}) });
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

function sha256(text) {
  return `sha256:${createHash("sha256").update(String(text)).digest("hex")}`;
}

function isoOf(now) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  return new Date(Number.isFinite(ms) ? ms : Date.now()).toISOString();
}

function parseInstant(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const text = value.trim();
  if (/^\d+$/.test(text)) return Number(text);
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? ms : null;
}

function round6(n) {
  return Math.round(n * 1e6) / 1e6;
}

function writeJsonAtomic(file, doc) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, file);
}

function readJsonOrNull(file, code, label) {
  if (!fs.existsSync(file)) return null;
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw admError(code, `cannot read ${label} '${file}': ${err?.message || err}`);
  }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw admError(code, `${label} '${file}' is not valid JSON: ${err?.message || err}`);
  }
}

// ── Fixed probe set (50–100) ────────────────────────────────────────────────

export function defaultProbeSetFile() {
  return path.join(HERE, "adm-smoke-probes.json");
}

function normalizeProbe(raw) {
  const p = isPlainObject(raw) ? raw : {};
  const out = {
    id: String(p.id ?? "").trim(),
    domain: typeof p.domain === "string" && p.domain.trim() ? p.domain.trim() : "coding",
    stratum: typeof p.stratum === "string" && p.stratum.trim() ? p.stratum.trim() : "default",
    goal: String(p.goal ?? ""),
    expectedSelected: Array.isArray(p.expectedSelected) ? p.expectedSelected.map(String) : [],
  };
  if (Array.isArray(p.expectedNotSelected) && p.expectedNotSelected.length > 0) {
    out.expectedNotSelected = p.expectedNotSelected.map(String);
  }
  return out;
}

export function validateProbeSet(doc) {
  const errors = [];
  if (!isPlainObject(doc)) return { ok: false, errors: ["probe set must be a JSON object"] };
  if (doc.schema !== ADM_PROBE_SET_SCHEMA) {
    errors.push(`probe set schema must be '${ADM_PROBE_SET_SCHEMA}' (got '${String(doc.schema)}')`);
  }
  const probes = Array.isArray(doc.probes) ? doc.probes : [];
  if (probes.length < ADM_PROBE_COUNT_MIN || probes.length > ADM_PROBE_COUNT_MAX) {
    errors.push(`probe set must contain ${ADM_PROBE_COUNT_MIN}–${ADM_PROBE_COUNT_MAX} probes (got ${probes.length})`);
  }
  const seen = new Set();
  probes.forEach((raw, i) => {
    const p = normalizeProbe(raw);
    if (!p.id) errors.push(`probes[${i}].id must be a non-empty string`);
    else if (seen.has(p.id)) errors.push(`probes[${i}].id '${p.id}' is duplicated`);
    else seen.add(p.id);
    if (!p.goal.trim()) errors.push(`probes[${i}].goal must be a non-empty string`);
    if (p.expectedSelected.length === 0) errors.push(`probes[${i}].expectedSelected must be a non-empty array of capability ids`);
  });
  return { ok: errors.length === 0, errors };
}

/**
 * Load the fixed probe fixture (default: lib/adm-smoke-probes.json). The set is
 * fixed on disk — never sampled from live traffic — and MUST hold 50–100
 * probes; anything else fails closed with ADM_PROBE_SET_INVALID.
 */
export function loadFixedProbeSet({ file = null } = {}) {
  const filePath = file ? path.resolve(file) : defaultProbeSetFile();
  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch (err) {
    throw admError("ADM_PROBE_SET_INVALID", `cannot read fixed probe set '${filePath}': ${err?.message || err}`);
  }
  const check = validateProbeSet(doc);
  if (!check.ok) {
    throw admError("ADM_PROBE_SET_INVALID", `invalid fixed probe set '${filePath}': ${check.errors.join("; ")}`, {
      errors: check.errors,
      file: filePath,
    });
  }
  const probes = doc.probes.map(normalizeProbe);
  const digest = sha256(canonicalJson({ schema: ADM_PROBE_SET_SCHEMA, probes }));
  return { schema: ADM_PROBE_SET_SCHEMA, file: filePath, probes, digest, probeCount: probes.length };
}

/**
 * Replay the fixed probes against a registry atom list. Pure + deterministic:
 * each probe's goal is assembled with the same capability-set/1 kernel and
 * passes iff every expected capabilitiy id is selected (and no forbidden id is).
 * A probe that throws during assembly counts as a miss — never dropped silently.
 */
export function replayFixedProbes({ probes, atoms, scorer = null } = {}) {
  if (!Array.isArray(probes)) throw admError("ADM_PROBE_SET_INVALID", "probes must be an array");
  if (probes.length < ADM_PROBE_COUNT_MIN || probes.length > ADM_PROBE_COUNT_MAX) {
    throw admError(
      "ADM_PROBE_SET_INVALID",
      `fixed probe replay needs ${ADM_PROBE_COUNT_MIN}–${ADM_PROBE_COUNT_MAX} probes (got ${probes.length})`,
    );
  }
  if (!Array.isArray(atoms)) throw admError("ADM_REGISTRY_INVALID", "replayFixedProbes needs an atoms array");
  const normalizedProbes = probes.map(normalizeProbe);
  const probeSetDigest = sha256(canonicalJson({ schema: ADM_PROBE_SET_SCHEMA, probes: normalizedProbes }));
  const results = [];
  const strata = {};
  let passed = 0;
  for (const probe of normalizedProbes) {
    let predicted;
    if (typeof scorer === "function") {
      let out = null;
      try {
        out = scorer({ probe, atoms });
      } catch {
        out = null;
      }
      predicted = Array.isArray(out) ? out.map(String) : Array.isArray(out?.selectedIds) ? out.selectedIds.map(String) : [];
    } else {
      try {
        const set = resolveCapabilitySet({
          goal: probe.goal,
          role: null,
          catalog: atoms,
          permissions: ["*"],
          budget: ADM_REPLAY_BUDGET,
          maxOptional: ADM_REPLAY_MAX_OPTIONAL,
        });
        predicted = set.selected.map((s) => s.id);
      } catch {
        predicted = [];
      }
    }
    const expected = probe.expectedSelected;
    const forbidden = probe.expectedNotSelected ?? [];
    const ok = expected.length > 0
      && expected.every((id) => predicted.includes(id))
      && forbidden.every((id) => !predicted.includes(id));
    if (ok) passed += 1;
    const key = probe.stratum || probe.domain || "default";
    if (!strata[key]) strata[key] = { total: 0, passed: 0 };
    strata[key].total += 1;
    if (ok) strata[key].passed += 1;
    results.push({ id: probe.id, ok, expectedSelected: expected, predicted });
  }
  const probeCount = normalizedProbes.length;
  const score = probeCount > 0 ? passed / probeCount : 0;
  return {
    schema: ADM_PROBE_REPLAY_SCHEMA,
    probeSetDigest,
    probeCount,
    passed,
    failed: probeCount - passed,
    score: round6(score),
    strata,
    failures: results
      .filter((row) => !row.ok)
      .map(({ id, expectedSelected, predicted }) => ({ id, expectedSelected, predicted })),
  };
}

// ── Registry diff ───────────────────────────────────────────────────────────

/**
 * Field-level diff between two atom lists using the exact projection that
 * registryDigestOf hashes. `changed` is the digest comparison — identical to
 * what a decision record / adapter carries.
 */
export function diffRegistryAtoms({ previousAtoms = null, nextAtoms = [] } = {}) {
  const nextList = normalizeRegistryAtoms(nextAtoms);
  const nextRegistry = registryDigestOf(nextList);
  if (!Array.isArray(previousAtoms)) {
    return {
      schema: ADM_REGISTRY_DIFF_SCHEMA,
      changed: nextList.length > 0,
      atomDiffAvailable: false,
      previous: null,
      next: nextRegistry,
      added: nextList.map((a) => a.id),
      removed: [],
      changedAtoms: [],
      counts: { previous: 0, next: nextList.length, added: nextList.length, removed: 0, changed: 0 },
    };
  }
  const prevList = normalizeRegistryAtoms(previousAtoms);
  const prevRegistry = registryDigestOf(prevList);
  const prevById = new Map(prevList.map((a) => [a.id, a]));
  const nextById = new Map(nextList.map((a) => [a.id, a]));
  const added = nextList.filter((a) => !prevById.has(a.id)).map((a) => a.id);
  const removed = prevList.filter((a) => !nextById.has(a.id)).map((a) => a.id);
  const changedAtoms = [];
  for (const [id, nextAtom] of nextById) {
    const prevAtom = prevById.get(id);
    if (!prevAtom) continue;
    const fields = REGISTRY_ATOM_FIELDS.filter((field) => canonicalJson(prevAtom[field]) !== canonicalJson(nextAtom[field]));
    if (fields.length > 0) changedAtoms.push({ id, fields });
  }
  return {
    schema: ADM_REGISTRY_DIFF_SCHEMA,
    changed: prevRegistry.digest !== nextRegistry.digest,
    atomDiffAvailable: true,
    previous: prevRegistry,
    next: nextRegistry,
    added,
    removed,
    changedAtoms,
    counts: {
      previous: prevList.length,
      next: nextList.length,
      added: added.length,
      removed: removed.length,
      changed: changedAtoms.length,
    },
  };
}

// ── ADM state / adapter store (files under <root>/adm/) ─────────────────────

export function resolveAdmDir({ root = null, env = process.env, home = null } = {}) {
  const effEnv = env ?? process.env;
  const rawRoot = typeof root === "string" && root.trim()
    ? root.trim()
    : typeof effEnv?.FACET_ROOT === "string" && effEnv.FACET_ROOT.trim()
      ? effEnv.FACET_ROOT.trim()
      : null;
  const base = rawRoot ? path.resolve(rawRoot) : path.join(home || effEnv?.HOME || os.homedir(), ".facet");
  return path.join(base, "adm");
}

export function resolveRegistryStateFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "registry-state.json");
}

export function resolveActiveAdapterFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "active-adapter.json");
}

export function resolveAdaptersDir({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "adapters");
}

export function resolveAdapterAuditFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "adapter-audit.jsonl");
}

/**
 * Append-only adapter lifecycle audit (register / promote / rollback). Each
 * line is one adm-adapter-audit/1 entry; existing lines are never rewritten.
 */
export function readAdapterAudit({ root, env = process.env, home = null } = {}) {
  const file = resolveAdapterAuditFile({ root, env, home });
  if (!fs.existsSync(file)) return [];
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (err) {
    throw admError("ADM_STATE_INVALID", `cannot read ADM adapter audit '${file}': ${err?.message || err}`);
  }
  const entries = [];
  for (const [i, line] of text.split("\n").entries()) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const entry = JSON.parse(trimmed);
      if (!isPlainObject(entry) || entry.schema !== ADM_ADAPTER_AUDIT_SCHEMA) {
        throw new Error(`line is not a ${ADM_ADAPTER_AUDIT_SCHEMA} object`);
      }
      entries.push(entry);
    } catch (err) {
      throw admError("ADM_STATE_INVALID", `ADM adapter audit '${file}' line ${i + 1} is invalid: ${err?.message || err}`);
    }
  }
  return entries;
}

function appendAdapterAudit({ root, env, home, entry }) {
  const file = resolveAdapterAuditFile({ root, env, home });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const record = { schema: ADM_ADAPTER_AUDIT_SCHEMA, ...entry };
  fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
  return record;
}

export function resolveRegistryPatrolPolicyFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "registry-patrol.json");
}

export function resolveRegistryPatrolStateFile({ root = null, env = process.env, home = null } = {}) {
  return path.join(resolveAdmDir({ root, env, home }), "registry-patrol-state.json");
}

export function readRegistryState({ root, env = process.env, home = null } = {}) {
  const file = resolveRegistryStateFile({ root, env, home });
  const doc = readJsonOrNull(file, "ADM_STATE_INVALID", "ADM registry state");
  if (doc === null) return null;
  if (!isPlainObject(doc)) throw admError("ADM_STATE_INVALID", `ADM registry state '${file}' must be a JSON object`);
  return doc;
}

export function writeRegistryState({ root, env = process.env, home = null, state } = {}) {
  const file = resolveRegistryStateFile({ root, env, home });
  writeJsonAtomic(file, state);
  return file;
}

export function readActiveAdapterPointer({ root, env = process.env, home = null } = {}) {
  const file = resolveActiveAdapterFile({ root, env, home });
  const doc = readJsonOrNull(file, "ADM_STATE_INVALID", "ADM active adapter pointer");
  if (doc === null) return null;
  if (!isPlainObject(doc)) throw admError("ADM_STATE_INVALID", `ADM active adapter pointer '${file}' must be a JSON object`);
  return doc;
}

function writeActiveAdapterPointer({ root, env, home, pointer }) {
  const file = resolveActiveAdapterFile({ root, env, home });
  writeJsonAtomic(file, pointer);
  return file;
}

function adapterRecordFile({ root, env, home, adapterId }) {
  if (typeof adapterId !== "string" || !ADAPTER_ID_RE.test(adapterId)) {
    throw admError("ADM_ADAPTER_INVALID", `adapterId '${String(adapterId)}' must match ${ADAPTER_ID_RE}`);
  }
  return path.join(resolveAdaptersDir({ root, env, home }), `${adapterId}.json`);
}

export function readAdapterRecord({ root, env = process.env, home = null, adapterId } = {}) {
  if (typeof adapterId !== "string" || !ADAPTER_ID_RE.test(adapterId)) return null;
  const file = path.join(resolveAdaptersDir({ root, env, home }), `${adapterId}.json`);
  const doc = readJsonOrNull(file, "ADM_STATE_INVALID", `ADM adapter '${adapterId}'`);
  if (doc === null) return null;
  if (!isPlainObject(doc) || doc.schema !== ADM_ADAPTER_SCHEMA) {
    throw admError("ADM_STATE_INVALID", `ADM adapter record '${file}' is not a valid ${ADM_ADAPTER_SCHEMA} object`);
  }
  return doc;
}

export function listAdapterRecords({ root, env = process.env, home = null } = {}) {
  const dir = resolveAdaptersDir({ root, env, home });
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return [];
  }
  const records = [];
  for (const name of names) {
    const adapterId = name.slice(0, -".json".length);
    const record = readAdapterRecord({ root, env, home, adapterId });
    if (record) records.push(record);
  }
  return records;
}

// ── Eval gate ───────────────────────────────────────────────────────────────

/**
 * Evaluate the ADM eval gate on an adm-eval/1 report. Fail-closed: a missing or
 * malformed report never passes; an explicit passed:false never passes.
 */
export function evaluateEvalGate({
  report,
  minScore = ADM_DEFAULT_EVAL_MIN_SCORE,
  maxDrop = ADM_DEFAULT_EVAL_MAX_DROP,
} = {}) {
  const r = isPlainObject(report) ? report : null;
  const rawScore = r ? Number(r.score) : NaN;
  const score = Number.isFinite(rawScore) ? rawScore : null;
  const rawBaseline = r && r.baselineScore !== undefined && r.baselineScore !== null ? Number(r.baselineScore) : null;
  const baselineScore = rawBaseline !== null && Number.isFinite(rawBaseline) ? rawBaseline : null;
  const drop = score !== null && baselineScore !== null ? round6(baselineScore - score) : null;
  const checks = [
    {
      id: "E1",
      name: "report_present",
      ok: Boolean(r) && r.schema === ADM_EVAL_SCHEMA,
      value: { schema: r?.schema ?? null },
      threshold: { schema: ADM_EVAL_SCHEMA },
    },
    {
      id: "E2",
      name: "score_valid",
      ok: score !== null && score >= 0 && score <= 1,
      value: { score },
      threshold: { range: [0, 1] },
    },
    {
      id: "E3",
      name: "min_score",
      ok: score !== null && score >= minScore,
      value: { score },
      threshold: { minScore },
    },
    {
      id: "E4",
      name: "no_regression",
      ok: drop === null || drop <= maxDrop,
      value: { score, baselineScore, drop },
      threshold: { maxDrop },
    },
    {
      id: "E5",
      name: "not_marked_failed",
      ok: r !== null && r.passed !== false,
      value: { passed: r?.passed ?? null },
      threshold: { mustNotBe: false },
    },
  ];
  return {
    schema: ADM_EVAL_GATE_SCHEMA,
    ok: checks.every((check) => check.ok),
    checks,
    metrics: { score, baselineScore, drop },
  };
}

// ── Training window / adapter registration ──────────────────────────────────

export function normalizeTrainingWindow(raw) {
  if (!isPlainObject(raw)) {
    throw admError("ADM_TRAINING_WINDOW_INVALID", "trainingWindow is required: { since, until } (ISO instant or epoch ms)");
  }
  const sinceRaw = raw.since ?? raw.from ?? raw.start ?? raw.startAt;
  const untilRaw = raw.until ?? raw.to ?? raw.end ?? raw.endAt;
  const sinceMs = parseInstant(sinceRaw);
  const untilMs = parseInstant(untilRaw);
  if (sinceMs === null || untilMs === null) {
    throw admError("ADM_TRAINING_WINDOW_INVALID", "trainingWindow needs both a valid start (since/from) and end (until/to) instant", {
      since: sinceRaw ?? null,
      until: untilRaw ?? null,
    });
  }
  if (sinceMs > untilMs) {
    throw admError("ADM_TRAINING_WINDOW_INVALID", "trainingWindow start must not be after its end", {
      since: new Date(sinceMs).toISOString(),
      until: new Date(untilMs).toISOString(),
    });
  }
  return {
    schema: ADM_TRAINING_WINDOW_SCHEMA,
    since: new Date(sinceMs).toISOString(),
    until: new Date(untilMs).toISOString(),
  };
}

/**
 * Register a (re)trained adapter record and apply the eval gate:
 *   · record always written under <root>/adm/adapters/<adapterId>.json;
 *   · status=candidate unless the eval gate passes;
 *   · active 指针只有在 eval gate 通过后才移动 — gate 不过时指针文件不落盘、
 *     不改写；旧适配器记录保留，新适配器记录 parentAdapterId 与 trainingWindow。
 */
export function registerRetrainedAdapter({
  root,
  env = process.env,
  home = null,
  adapter = null,
  now = Date.now(),
} = {}) {
  const spec = isPlainObject(adapter) ? adapter : {};
  const nowMs = parseInstant(now) ?? Date.now();
  const pointerBefore = readActiveAdapterPointer({ root, env, home });
  const parentAdapterId = spec.parentAdapterId !== undefined
    ? (typeof spec.parentAdapterId === "string" && spec.parentAdapterId.trim() ? spec.parentAdapterId.trim() : null)
    : (pointerBefore?.activeAdapterId ?? null);
  const rootBaseline = spec.rootBaseline === true;
  if (!parentAdapterId && !rootBaseline) {
    throw admError(
      "ADM_PARENT_REQUIRED",
      "a retrained adapter must record parentAdapterId (or pass rootBaseline:true for the root adapter)",
    );
  }
  const trainingWindow = normalizeTrainingWindow(spec.trainingWindow);
  if (typeof spec.registryDigest !== "string" || !spec.registryDigest.trim()) {
    throw admError("ADM_ADAPTER_INVALID", "adapter.registryDigest must be a non-empty string");
  }
  const registryDigest = spec.registryDigest.trim();
  let datasetDigest = typeof spec.datasetDigest === "string" && spec.datasetDigest.trim() ? spec.datasetDigest.trim() : null;
  if (!datasetDigest && !rootBaseline) {
    throw admError("ADM_ADAPTER_INVALID", "adapter.datasetDigest must be a non-empty string");
  }
  const gate = evaluateEvalGate({
    report: spec.eval,
    ...(spec.minScore !== undefined ? { minScore: spec.minScore } : {}),
    ...(spec.maxDrop !== undefined ? { maxDrop: spec.maxDrop } : {}),
  });
  // Default behavior is unchanged: a passing eval gate activates immediately.
  // Operators can keep the record in candidate for staged promote/rollback by
  // setting deferActivation:true (or autoActivate:false / startStage:"candidate").
  const deferActivation = spec.deferActivation === true
    || spec.autoActivate === false
    || spec.startStage === "candidate"
    || spec.stage === "candidate";
  const status = gate.ok ? (deferActivation ? "candidate" : "active") : "candidate";
  const baseModel = typeof spec.baseModel === "string" && spec.baseModel.trim() ? spec.baseModel.trim() : null;
  const coveredRegistryDigests = Array.isArray(spec.coveredRegistryDigests)
    ? [...new Set(spec.coveredRegistryDigests.map((d) => String(d ?? "").trim()).filter(Boolean))]
    : null;
  const explicitId = typeof spec.adapterId === "string" && spec.adapterId.trim() ? spec.adapterId.trim() : null;
  const adapterId = explicitId ?? `adm_${sha256(canonicalJson({
    parentAdapterId,
    registryDigest,
    datasetDigest,
    trainingWindow,
    baseModel,
  })).slice(7, 23)}`;
  const file = adapterRecordFile({ root, env, home, adapterId });
  const existing = readAdapterRecord({ root, env, home, adapterId });
  const record = {
    schema: ADM_ADAPTER_SCHEMA,
    adapterId,
    parentAdapterId,
    trainingWindow,
    registryDigest,
    datasetDigest,
    baseModel,
    ...(coveredRegistryDigests && coveredRegistryDigests.length > 0 ? { coveredRegistryDigests } : {}),
    eval: {
      report: isPlainObject(spec.eval) ? spec.eval : null,
      gate,
    },
    status,
    createdAt: existing?.createdAt ?? isoOf(nowMs),
    updatedAt: isoOf(nowMs),
  };
  writeJsonAtomic(file, record);

  let activated = false;
  let pointerAfter = pointerBefore;
  if (gate.ok && !deferActivation) {
    if (pointerBefore?.activeAdapterId !== adapterId) {
      pointerAfter = {
        schema: ADM_ACTIVE_ADAPTER_SCHEMA,
        activeAdapterId: adapterId,
        previousActiveAdapterId: pointerBefore?.activeAdapterId ?? null,
        updatedAt: isoOf(nowMs),
      };
      writeActiveAdapterPointer({ root, env, home, pointer: pointerAfter });
      activated = true;
    }
  }
  const deduped = Boolean(existing) && canonicalJson(existing) === canonicalJson(record);
  let auditEntry = null;
  if (!deduped) {
    auditEntry = appendAdapterAudit({
      root,
      env,
      home,
      entry: {
        at: isoOf(nowMs),
        action: "register",
        adapterId,
        fromStage: existing?.status ?? null,
        toStage: status,
        stage: status,
        deferredActivation: deferActivation,
        registryDigest,
        datasetDigest,
        baseModel,
        activeAdapterIdBefore: pointerBefore?.activeAdapterId ?? null,
        activeAdapterIdAfter: pointerAfter?.activeAdapterId ?? null,
        operator: typeof spec.operator === "string" && spec.operator.trim()
          ? spec.operator.trim()
          : (typeof spec.by === "string" && spec.by.trim() ? spec.by.trim() : null),
      },
    });
  }
  return {
    ok: true,
    schema: "adm-adapter-register/1",
    adapterId,
    adapter: record,
    gate,
    activated,
    activePointer: pointerAfter,
    activePointerFile: resolveActiveAdapterFile({ root, env, home }),
    adapterFile: file,
    auditFile: resolveAdapterAuditFile({ root, env, home }),
    auditEntry,
    deduped,
  };
}

function adapterRegistryCoverage(record) {
  const covered = [];
  if (typeof record?.registryDigest === "string" && record.registryDigest.trim()) covered.push(record.registryDigest.trim());
  if (Array.isArray(record?.coveredRegistryDigests)) {
    for (const d of record.coveredRegistryDigests) {
      if (typeof d === "string" && d.trim() && !covered.includes(d.trim())) covered.push(d.trim());
    }
  }
  return covered;
}

function adapterEvalGateOk(record) {
  const storedGate = record?.eval?.gate;
  if (isPlainObject(storedGate)) return storedGate.ok === true;
  const reports = [];
  if (isPlainObject(record?.eval?.report)) reports.push(record.eval.report);
  if (isPlainObject(record?.eval) && record.eval.schema === ADM_EVAL_SCHEMA) reports.push(record.eval);
  if (isPlainObject(record?.evalReport)) reports.push(record.evalReport);
  return reports.some((report) => evaluateEvalGate({ report }).ok);
}

function normalizeCurrentRegistryDigests({ currentRegistryDigest = null, currentRegistryDigests = null } = {}) {
  const raw = [];
  if (Array.isArray(currentRegistryDigests)) raw.push(...currentRegistryDigests);
  if (currentRegistryDigest !== null && currentRegistryDigest !== undefined) raw.push(currentRegistryDigest);
  return [...new Set(raw.map((d) => String(d ?? "").trim()).filter(Boolean))];
}

/**
 * Promote an adapter through candidate → shadow → canary → active.
 *   · only records whose eval gate passed may leave candidate;
 *   · stages advance strictly one step at a time;
 *   · promoting to active requires the adapter's training coverage to include
 *     the current registryDigest (fail-closed with ADM_ADAPTER_REGISTRY_UNCOVERED);
 *   · every transition appends an adm-adapter-audit/1 line;
 *   · only the active transition moves the active adapter pointer; previous
 *     adapters are never deleted or rewritten.
 */
export function promoteAdapter({
  root,
  env = process.env,
  home = null,
  adapterId = null,
  stage = null,
  currentRegistryDigest = null,
  currentRegistryDigests = null,
  now = Date.now(),
  actor = null,
} = {}) {
  const nowMs = parseInstant(now) ?? Date.now();
  if (typeof adapterId !== "string" || !ADAPTER_ID_RE.test(adapterId.trim())) {
    throw admError("ADM_ADAPTER_INVALID", `adapterId '${String(adapterId)}' must match ${ADAPTER_ID_RE}`);
  }
  const id = adapterId.trim();
  if (!ADM_ADAPTER_PROMOTE_STAGES.includes(stage)) {
    throw admError(
      "ADM_ADAPTER_STAGE_INVALID",
      `promote stage must be one of ${ADM_ADAPTER_PROMOTE_STAGES.join("|")} (got '${String(stage)}')`,
      { stage: stage ?? null, allowed: [...ADM_ADAPTER_PROMOTE_STAGES] },
    );
  }
  const record = readAdapterRecord({ root, env, home, adapterId: id });
  if (!record) throw admError("ADM_ADAPTER_NOT_FOUND", `adapter '${id}' does not exist`);
  if (!adapterEvalGateOk(record)) {
    throw admError(
      "ADM_ADAPTER_GATE_REQUIRED",
      `adapter '${id}' has not passed the eval gate and cannot be promoted`,
      { adapterId: id, gate: record.eval?.gate ?? null },
    );
  }
  const fromStage = record.status;
  if (fromStage === stage) {
    const pointerSame = readActiveAdapterPointer({ root, env, home });
    return {
      ok: true,
      schema: ADM_ADAPTER_PROMOTE_SCHEMA,
      adapterId: id,
      fromStage,
      toStage: stage,
      stage,
      transitioned: false,
      activated: false,
      unchanged: true,
      adapter: record,
      activePointer: pointerSame,
      activePointerFile: resolveActiveAdapterFile({ root, env, home }),
      adapterFile: adapterRecordFile({ root, env, home, adapterId: id }),
      auditFile: resolveAdapterAuditFile({ root, env, home }),
      auditEntry: null,
    };
  }
  const expectedFrom = ADM_ADAPTER_STAGE_PREDECESSOR[stage];
  if (fromStage !== expectedFrom) {
    throw admError(
      "ADM_ADAPTER_STAGE_TRANSITION_INVALID",
      `adapter '${id}' cannot transition from '${String(fromStage)}' to '${stage}' (expected from '${expectedFrom}')`,
      { adapterId: id, fromStage, toStage: stage, expectedFromStage: expectedFrom },
    );
  }
  const currentDigests = normalizeCurrentRegistryDigests({ currentRegistryDigest, currentRegistryDigests });
  const covered = adapterRegistryCoverage(record);
  if (stage === "active") {
    if (currentDigests.length === 0) {
      throw admError(
        "ADM_REGISTRY_DIGEST_REQUIRED",
        "promoting an adapter to active needs the current registryDigest (pass --packs-dir or --registry-digest)",
        { adapterId: id },
      );
    }
    if (!currentDigests.some((d) => covered.includes(d))) {
      throw admError(
        "ADM_ADAPTER_REGISTRY_UNCOVERED",
        `adapter '${id}' registryDigest '${record.registryDigest}' is not within the training coverage of the current registry`,
        {
          adapterId: id,
          adapterRegistryDigest: record.registryDigest,
          coveredRegistryDigests: covered,
          currentRegistryDigests: currentDigests,
        },
      );
    }
  }
  const pointerBefore = readActiveAdapterPointer({ root, env, home });
  const file = adapterRecordFile({ root, env, home, adapterId: id });
  const nextRecord = {
    ...record,
    status: stage,
    updatedAt: isoOf(nowMs),
    ...(stage === "active" ? { activatedAt: isoOf(nowMs) } : {}),
  };
  writeJsonAtomic(file, nextRecord);

  let pointerAfter = pointerBefore;
  let activated = false;
  if (stage === "active") {
    const previousActiveId = pointerBefore?.activeAdapterId ?? null;
    pointerAfter = {
      schema: ADM_ACTIVE_ADAPTER_SCHEMA,
      activeAdapterId: id,
      previousActiveAdapterId: previousActiveId && previousActiveId !== id
        ? previousActiveId
        : (pointerBefore?.previousActiveAdapterId ?? null),
      updatedAt: isoOf(nowMs),
    };
    writeActiveAdapterPointer({ root, env, home, pointer: pointerAfter });
    activated = pointerBefore?.activeAdapterId !== id;
  }
  const auditEntry = appendAdapterAudit({
    root,
    env,
    home,
    entry: {
      at: isoOf(nowMs),
      action: "promote",
      adapterId: id,
      fromStage,
      toStage: stage,
      stage,
      registryDigest: record.registryDigest,
      currentRegistryDigests: stage === "active" ? currentDigests : null,
      activeAdapterIdBefore: pointerBefore?.activeAdapterId ?? null,
      activeAdapterIdAfter: pointerAfter?.activeAdapterId ?? null,
      operator: typeof actor === "string" && actor.trim() ? actor.trim() : null,
    },
  });
  return {
    ok: true,
    schema: ADM_ADAPTER_PROMOTE_SCHEMA,
    adapterId: id,
    fromStage,
    toStage: stage,
    stage,
    transitioned: true,
    activated,
    unchanged: false,
    adapter: nextRecord,
    activePointer: pointerAfter,
    activePointerFile: resolveActiveAdapterFile({ root, env, home }),
    adapterFile: file,
    auditFile: resolveAdapterAuditFile({ root, env, home }),
    auditEntry,
    currentRegistryDigests: stage === "active" ? currentDigests : null,
  };
}

/**
 * Roll the active adapter pointer back to the previous adapter. The rolled
 * back adapter record is retained (status=rolled_back); the restored adapter
 * record is retained and set back to status=active; audit is appended.
 */
export function rollbackAdapter({
  root,
  env = process.env,
  home = null,
  targetAdapterId = null,
  now = Date.now(),
  actor = null,
} = {}) {
  const nowMs = parseInstant(now) ?? Date.now();
  const pointerBefore = readActiveAdapterPointer({ root, env, home });
  if (!pointerBefore?.activeAdapterId) {
    throw admError("ADM_ADAPTER_NO_ACTIVE", "no active adapter pointer exists to roll back");
  }
  const rolledBackId = pointerBefore.activeAdapterId;
  const explicitTarget = typeof targetAdapterId === "string" && targetAdapterId.trim() ? targetAdapterId.trim() : null;
  const restoredId = explicitTarget ?? (typeof pointerBefore.previousActiveAdapterId === "string" && pointerBefore.previousActiveAdapterId.trim()
    ? pointerBefore.previousActiveAdapterId.trim()
    : null);
  if (!restoredId) {
    throw admError("ADM_ADAPTER_NO_ROLLBACK_TARGET", "active adapter pointer has no previousActiveAdapterId to roll back to", {
      activeAdapterId: rolledBackId,
    });
  }
  if (restoredId === rolledBackId) {
    throw admError("ADM_ADAPTER_ROLLBACK_INVALID", `cannot roll back adapter '${rolledBackId}' to itself`);
  }
  const rolledBackRecord = readAdapterRecord({ root, env, home, adapterId: rolledBackId });
  if (!rolledBackRecord) {
    throw admError("ADM_ADAPTER_NOT_FOUND", `active adapter record '${rolledBackId}' is missing`);
  }
  const restoredRecord = readAdapterRecord({ root, env, home, adapterId: restoredId });
  if (!restoredRecord) {
    throw admError("ADM_ADAPTER_NOT_FOUND", `rollback target adapter '${restoredId}' does not exist`);
  }
  const at = isoOf(nowMs);
  const nextRolledBack = { ...rolledBackRecord, status: "rolled_back", rolledBackAt: at, updatedAt: at };
  writeJsonAtomic(adapterRecordFile({ root, env, home, adapterId: rolledBackId }), nextRolledBack);
  const nextRestored = { ...restoredRecord, status: "active", updatedAt: at };
  writeJsonAtomic(adapterRecordFile({ root, env, home, adapterId: restoredId }), nextRestored);
  const pointerAfter = {
    schema: ADM_ACTIVE_ADAPTER_SCHEMA,
    activeAdapterId: restoredId,
    previousActiveAdapterId: rolledBackId,
    rolledBackFromAdapterId: rolledBackId,
    rolledBackAt: at,
    updatedAt: at,
  };
  writeActiveAdapterPointer({ root, env, home, pointer: pointerAfter });
  const auditEntry = appendAdapterAudit({
    root,
    env,
    home,
    entry: {
      at,
      action: "rollback",
      adapterId: rolledBackId,
      restoredAdapterId: restoredId,
      fromStage: rolledBackRecord.status,
      toStage: "rolled_back",
      stage: "rolled_back",
      registryDigest: rolledBackRecord.registryDigest ?? null,
      activeAdapterIdBefore: rolledBackId,
      activeAdapterIdAfter: restoredId,
      operator: typeof actor === "string" && actor.trim() ? actor.trim() : null,
    },
  });
  return {
    ok: true,
    schema: ADM_ADAPTER_ROLLBACK_SCHEMA,
    rolledBackAdapterId: rolledBackId,
    restoredAdapterId: restoredId,
    adapterId: restoredId,
    activeAdapterId: restoredId,
    activePointer: pointerAfter,
    rolledBackAdapter: nextRolledBack,
    restoredAdapter: nextRestored,
    activePointerFile: resolveActiveAdapterFile({ root, env, home }),
    rolledBackAdapterFile: adapterRecordFile({ root, env, home, adapterId: rolledBackId }),
    restoredAdapterFile: adapterRecordFile({ root, env, home, adapterId: restoredId }),
    auditFile: resolveAdapterAuditFile({ root, env, home }),
    auditEntry,
  };
}

// ── Retrain recipe: 20–30% stratified replay + KL anchor ────────────────────

export function composeRetrainDatasetRecipe({
  replayRatio = ADM_DEFAULT_REPLAY_RATIO,
  registryDigest = null,
  previousRegistryDigest = null,
  parentDatasetDigest = null,
  strata = ["verdict", "domain"],
} = {}) {
  const ratio = Number(replayRatio);
  if (!Number.isFinite(ratio) || ratio < ADM_REPLAY_RATIO_MIN - 1e-9 || ratio > ADM_REPLAY_RATIO_MAX + 1e-9) {
    throw admError(
      "ADM_REPLAY_RATIO_INVALID",
      `replayRatio must stay within [${ADM_REPLAY_RATIO_MIN}, ${ADM_REPLAY_RATIO_MAX}] (got ${String(replayRatio)})`,
    );
  }
  const cleanStrata = Array.isArray(strata)
    ? [...new Set(strata.map((s) => String(s).trim()).filter(Boolean))]
    : [];
  return {
    schema: ADM_RETRAIN_CARD_SCHEMA,
    registryDigest,
    previousRegistryDigest,
    parentDatasetDigest,
    replayRatio: ratio,
    replay: {
      stratified: true,
      ratio,
      strata: cleanStrata.length ? cleanStrata : ["verdict", "domain"],
      source: parentDatasetDigest ?? "parent_dataset",
    },
    freshRatio: round6(1 - ratio),
  };
}

export function composeKlAnchorConfig({
  parentAdapterId = null,
  coefficient = ADM_DEFAULT_KL_COEFFICIENT,
  temperature = ADM_DEFAULT_KL_TEMPERATURE,
} = {}) {
  const coef = Number(coefficient);
  const temp = Number(temperature);
  if (!Number.isFinite(coef) || coef < 0) {
    throw admError("ADM_KL_ANCHOR_INVALID", "kl anchor coefficient must be a non-negative number");
  }
  if (!Number.isFinite(temp) || temp <= 0) {
    throw admError("ADM_KL_ANCHOR_INVALID", "kl anchor temperature must be a positive number");
  }
  const parent = typeof parentAdapterId === "string" && parentAdapterId.trim() ? parentAdapterId.trim() : null;
  return {
    schema: ADM_RETRAIN_KL_ANCHOR_SCHEMA,
    enabled: true,
    parentAdapterId: parent,
    reference: parent ? "parent_adapter_logits" : "rule_kernel_distribution",
    coefficient: coef,
    temperature: temp,
  };
}

// ── Registry diff → smoke → retrain work card ───────────────────────────────

function buildRetrainCard({
  registryDiff,
  smoke,
  dataset,
  klAnchor,
  parentAdapterId,
  trainingWindow,
  activeAdapterId,
  nowMs,
}) {
  const prevShort = String(registryDiff.previous?.digest ?? "none").slice(7, 15);
  const nextShort = String(registryDiff.next?.digest ?? "none").slice(7, 15);
  const dropPp = (Math.max(0, smoke.drop) * 100).toFixed(1);
  const thresholdPp = (smoke.threshold * 100).toFixed(1);
  const cardId = `adm-retrain-${sha256(canonicalJson({
    previousDigest: registryDiff.previous?.digest ?? null,
    nextDigest: registryDiff.next?.digest ?? null,
    probeSetDigest: smoke.probeSetDigest,
    parentAdapterId: parentAdapterId ?? null,
    threshold: smoke.threshold,
  })).slice(7, 19)}`;
  const prompt = [
    `ADM 增量重训：registry ${prevShort} → ${nextShort}`,
    `固定 probe 重放掉点 ${dropPp}pp > 阈值 ${thresholdPp}pp（${smoke.passed}/${smoke.probeCount} 通过，baseline ${(smoke.baselineScore * 100).toFixed(1)}% → ${(smoke.score * 100).toFixed(1)}%）`,
    `dataset: 分层 replay ${(dataset.replayRatio * 100).toFixed(0)}%（${dataset.replay.strata.join("/")}）+ KL anchor（${klAnchor.parentAdapterId ?? "rule_kernel_distribution"}，coef=${klAnchor.coefficient}，T=${klAnchor.temperature}）`,
    `训练完成后以 eval gate 评判新适配器：过 gate 前 active 指针不动（当前 active=${activeAdapterId ?? "none"}）；新适配器记录 parentAdapterId 与 trainingWindow。`,
  ].join("；");
  const raw = {
    schema: "run-card/1",
    id: cardId,
    title: `ADM 增量重训 ${prevShort} → ${nextShort}`,
    input: {
      prompt,
      kind: "adm.retrain",
      retrain: {
        schema: "adm-retrain-card/1",
        registryDiff: {
          schema: ADM_REGISTRY_DIFF_SCHEMA,
          previousDigest: registryDiff.previous?.digest ?? null,
          nextDigest: registryDiff.next?.digest ?? null,
          added: registryDiff.added,
          removed: registryDiff.removed,
          changedAtoms: registryDiff.changedAtoms,
          counts: registryDiff.counts,
        },
        smoke: {
          probeSetDigest: smoke.probeSetDigest,
          probeCount: smoke.probeCount,
          passed: smoke.passed,
          failed: smoke.failed,
          score: smoke.score,
          baselineScore: smoke.baselineScore,
          baselineSource: smoke.baselineSource,
          drop: smoke.drop,
          threshold: smoke.threshold,
          exceeded: smoke.exceeded,
        },
        dataset,
        klAnchor,
        parentAdapterId: parentAdapterId ?? null,
        trainingWindow,
      },
    },
    requires: { kinds: ["tool"], capabilities: [] },
    acceptance: [{ id: "adm-eval-gate", kind: "command-succeeds" }],
    budget: {},
    deadline: { seconds_max: 3600 },
    allowed_harnesses: [],
  };
  return { cardId, card: validateRunCard(raw), raw };
}

/**
 * Registry diff (compare current packs registry to the last observed registry),
 * fixed-probe replay on the current atoms vs the previous registry snapshot,
 * and — only when the drop exceeds the threshold — derive a retrain work card
 * in the work book. Never touches the active adapter pointer.
 *
 * Returns the full structured result; throws admError on invalid inputs/state.
 */
export function runAdmRegistryDiff({
  root,
  space = "default",
  store = null,
  packsDir = null,
  probeSet = null,
  probeSetFile = null,
  dropThreshold = ADM_DEFAULT_DROP_THRESHOLD,
  replayRatio = ADM_DEFAULT_REPLAY_RATIO,
  klAnchor = null,
  deriveRetrain = true,
  dryRun = false,
  now = Date.now(),
  env = process.env,
  home = null,
} = {}) {
  if (typeof packsDir !== "string" || !packsDir.trim()) {
    throw admError("ADM_PACKS_DIR_REQUIRED", "registry diff needs a packs directory (--packs-dir or FACET_PACKS_DIR)");
  }
  const threshold = Number(dropThreshold);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
    throw admError("ADM_DROP_THRESHOLD_INVALID", `dropThreshold must be a number in [0, 1] (got ${String(dropThreshold)})`);
  }
  const nowMs = parseInstant(now) ?? Date.now();
  const catalog = catalogFromPacksDir(packsDir);
  if (!Array.isArray(catalog.atoms) || catalog.atoms.length === 0) {
    throw admError("ADM_REGISTRY_EMPTY", `capability catalog is empty (packsDir=${packsDir})`, { skipped: catalog.skipped });
  }
  const nextAtoms = catalog.atoms;
  const nextRegistry = registryDigestOf(nextAtoms);
  const state = readRegistryState({ root, env, home });
  const activePointer = readActiveAdapterPointer({ root, env, home });
  const activeAdapter = activePointer?.activeAdapterId
    ? readAdapterRecord({ root, env, home, adapterId: activePointer.activeAdapterId })
    : null;
  const previousDigest = state?.registryDigest ?? activeAdapter?.registryDigest ?? null;
  const previousKnown = Boolean(previousDigest);
  const base = {
    schema: ADM_REGISTRY_DIFF_SCHEMA,
    ok: true,
    at: isoOf(nowMs),
    root: path.resolve(root),
    packsDir: path.resolve(packsDir),
    packs: catalog.packCount,
    skipped: catalog.skipped,
    registry: nextRegistry,
    activeAdapterId: activePointer?.activeAdapterId ?? null,
  };

  if (previousKnown && previousDigest === nextRegistry.digest) {
    return {
      ...base,
      changed: false,
      diff: {
        schema: ADM_REGISTRY_DIFF_SCHEMA,
        changed: false,
        atomDiffAvailable: false,
        previous: { schema: nextRegistry.schema ?? "registry-version/1", digest: previousDigest, atomCount: nextRegistry.atomCount },
        next: nextRegistry,
        added: [],
        removed: [],
        changedAtoms: [],
        counts: { previous: nextRegistry.atomCount, next: nextRegistry.atomCount, added: 0, removed: 0, changed: 0 },
      },
      smoke: null,
      retrainCard: { derived: false, reason: "unchanged" },
    };
  }

  const loaded = probeSet && Array.isArray(probeSet.probes)
    ? { probes: probeSet.probes.map(normalizeProbe), file: probeSet.file ?? null }
    : probeSet && Array.isArray(probeSet)
      ? (() => {
          const check = validateProbeSet({ schema: ADM_PROBE_SET_SCHEMA, probes: probeSet });
          if (!check.ok) throw admError("ADM_PROBE_SET_INVALID", `invalid probe set: ${check.errors.join("; ")}`, { errors: check.errors });
          return { probes: probeSet.map(normalizeProbe), file: null };
        })()
      : loadFixedProbeSet({ file: probeSetFile });

  const currentReplay = replayFixedProbes({ probes: loaded.probes, atoms: nextAtoms });
  const probeSetDigest = currentReplay.probeSetDigest;

  const previousSnapshot = previousDigest && store && typeof store.listRecords === "function"
    ? findCatalogSnapshot({ store, registryDigest: previousDigest })
    : null;
  const previousAtoms = previousSnapshot && Array.isArray(previousSnapshot.atoms) ? previousSnapshot.atoms : null;
  const diff = Array.isArray(previousAtoms)
    ? diffRegistryAtoms({ previousAtoms, nextAtoms })
    : {
        ...diffRegistryAtoms({ previousAtoms: null, nextAtoms }),
        changed: previousKnown,
        previous: previousDigest
          ? { schema: nextRegistry.schema, digest: previousDigest, atomCount: Number(state?.atomCount) || null }
          : null,
        counts: { previous: Number(state?.atomCount) || 0, next: nextAtoms.length, added: nextAtoms.length, removed: 0, changed: 0 },
      };

  let baselineScore;
  let baselineSource;
  if (previousAtoms) {
    const previousReplay = replayFixedProbes({ probes: loaded.probes, atoms: previousAtoms });
    baselineScore = previousReplay.score;
    baselineSource = "previous_snapshot";
  } else if (
    Number.isFinite(Number(state?.baselineScore))
    && state?.probeSetDigest === probeSetDigest
    && Number.isInteger(state?.probeCount)
    && state.probeCount === currentReplay.probeCount
  ) {
    baselineScore = Number(state.baselineScore);
    baselineSource = "registry_state";
  } else {
    baselineScore = currentReplay.score;
    baselineSource = previousDigest ? "no_baseline_established_now" : "baseline_established";
  }

  const drop = round6(baselineScore - currentReplay.score);
  const exceeded = drop > threshold + 1e-9;
  const smoke = {
    schema: currentReplay.schema,
    at: isoOf(nowMs),
    probeCount: currentReplay.probeCount,
    passed: currentReplay.passed,
    failed: currentReplay.failed,
    score: currentReplay.score,
    baselineScore: round6(baselineScore),
    baselineSource,
    drop,
    threshold,
    exceeded,
    probeSetDigest,
    strata: currentReplay.strata,
    failures: currentReplay.failures,
  };

  const parentAdapterId = activeAdapter?.adapterId ?? activePointer?.activeAdapterId ?? null;
  const previousAtMs = parseInstant(state?.updatedAt)
    ?? parseInstant(activeAdapter?.createdAt)
    ?? parseInstant(activeAdapter?.updatedAt)
    ?? nowMs;
  const trainingWindow = normalizeTrainingWindow({
    since: isoOf(Math.min(previousAtMs, nowMs)),
    until: isoOf(nowMs),
  });

  let retrainCard = {
    derived: false,
    reason: !previousKnown ? "baseline_established" : exceeded ? "derive_disabled" : "drop_within_threshold",
  };
  let dataset = null;
  let anchor = null;
  if (exceeded && previousKnown) {
    dataset = composeRetrainDatasetRecipe({
      replayRatio,
      registryDigest: nextRegistry.digest,
      previousRegistryDigest: previousDigest ?? null,
      parentDatasetDigest: activeAdapter?.datasetDigest ?? null,
    });
    anchor = composeKlAnchorConfig({
      parentAdapterId,
      ...(isPlainObject(klAnchor) ? klAnchor : {}),
    });
    if (deriveRetrain && !dryRun) {
      if (!store || typeof store.listRecords !== "function" || typeof store.putTask !== "function") {
        throw admError("ADM_STORE_REQUIRED", "deriving a retrain work card needs a work store");
      }
      const built = buildRetrainCard({
        registryDiff: diff,
        smoke,
        dataset,
        klAnchor: anchor,
        parentAdapterId,
        trainingWindow,
        activeAdapterId: activePointer?.activeAdapterId ?? null,
        nowMs,
      });
      const engine = createWorkEngine({ store, space });
      const task = engine.declare(built.raw, { now: nowMs, id: built.cardId });
      retrainCard = {
        derived: true,
        cardId: built.cardId,
        taskId: task?.id ?? built.cardId,
        taskState: task?.state ?? null,
        title: built.card.title,
        dataset,
        klAnchor: anchor,
        parentAdapterId,
        trainingWindow,
      };
    } else if (deriveRetrain && dryRun) {
      retrainCard = {
        derived: false,
        reason: "dry_run",
        wouldDerive: true,
        dataset,
        klAnchor: anchor,
        parentAdapterId,
        trainingWindow,
      };
    }
  }

  const nextState = {
    schema: ADM_REGISTRY_STATE_SCHEMA,
    registryDigest: nextRegistry.digest,
    atomCount: nextRegistry.atomCount,
    probeSetDigest,
    probeCount: currentReplay.probeCount,
    baselineScore: currentReplay.score,
    updatedAt: isoOf(nowMs),
    lastSmoke: {
      at: smoke.at,
      probeCount: smoke.probeCount,
      passed: smoke.passed,
      failed: smoke.failed,
      score: smoke.score,
      baselineScore: smoke.baselineScore,
      baselineSource: smoke.baselineSource,
      drop: smoke.drop,
      threshold: smoke.threshold,
      exceeded: smoke.exceeded,
      probeSetDigest,
      retrainCardId: retrainCard.derived ? retrainCard.cardId : null,
    },
  };
  if (!dryRun) writeRegistryState({ root, env, home, state: nextState });

  return {
    ...base,
    changed: previousKnown,
    baselineEstablished: !previousKnown,
    diff,
    smoke,
    retrainCard,
    registryState: nextState,
    dryRun: Boolean(dryRun),
  };
}

// ── Patrol entry point (巡检) ────────────────────────────────────────────────

export function readRegistryPatrolPolicy({ file = null, root = null, env = process.env, home = null } = {}) {
  const f = file || resolveRegistryPatrolPolicyFile({ root, env, home });
  const base = {
    schema: ADM_REGISTRY_PATROL_POLICY_SCHEMA,
    file: f,
    exists: false,
    enabled: false,
    minIntervalMs: ADM_DEFAULT_PATROL_INTERVAL_MS,
    packsDir: null,
    dropThreshold: null,
    replayRatio: null,
  };
  if (!fs.existsSync(f)) return base;
  const doc = readJsonOrNull(f, "INVALID_ADM_PATROL_POLICY", "ADM registry patrol policy");
  if (!isPlainObject(doc)) {
    throw admError("INVALID_ADM_PATROL_POLICY", `ADM registry patrol policy '${f}' must be a JSON object`);
  }
  if (doc.schema !== undefined && doc.schema !== ADM_REGISTRY_PATROL_POLICY_SCHEMA) {
    throw admError("INVALID_ADM_PATROL_POLICY", `ADM registry patrol policy schema must be '${ADM_REGISTRY_PATROL_POLICY_SCHEMA}'`, { file: f });
  }
  if (doc.enabled !== undefined && typeof doc.enabled !== "boolean") {
    throw admError("INVALID_ADM_PATROL_POLICY", "ADM registry patrol policy enabled must be a boolean", { file: f });
  }
  const minIntervalMs = doc.minIntervalMs === undefined ? ADM_DEFAULT_PATROL_INTERVAL_MS : Number(doc.minIntervalMs);
  if (!Number.isInteger(minIntervalMs) || minIntervalMs < 0) {
    throw admError("INVALID_ADM_PATROL_POLICY", "ADM registry patrol policy minIntervalMs must be a non-negative integer", { file: f });
  }
  return {
    ...base,
    exists: true,
    enabled: doc.enabled === true,
    minIntervalMs,
    packsDir: typeof doc.packsDir === "string" && doc.packsDir.trim() ? doc.packsDir.trim() : null,
    dropThreshold: doc.dropThreshold === undefined ? null : doc.dropThreshold,
    replayRatio: doc.replayRatio === undefined ? null : doc.replayRatio,
  };
}

function readRegistryPatrolState({ file = null, root = null, env = process.env, home = null } = {}) {
  const f = file || resolveRegistryPatrolStateFile({ root, env, home });
  const doc = readJsonOrNull(f, "ADM_STATE_INVALID", "ADM registry patrol state");
  return isPlainObject(doc) ? doc : null;
}

function defaultRepoPacksDir() {
  const cand = path.resolve(HERE, "..", "packs");
  return fs.existsSync(path.join(cand, "facet-guide", "manifest.json")) ? cand : null;
}

/**
 * Scheduled patrol entry: reads <root>/adm/registry-patrol.json (absent/disabled
 * ⇒ no-op), throttles by minIntervalMs, then runs runAdmRegistryDiff. The work
 * store is opened lazily only when the patrol is due. Returns one structured
 * result; never touches the active adapter pointer.
 */
export function runAdmRegistryPatrol({
  root = null,
  space = null,
  env = process.env,
  home = null,
  now = Date.now(),
  dryRun = false,
  policyFile = null,
  stateFile = null,
  storeUrl = null,
  backend = null,
  packsDir = null,
  probeSetFile = null,
  store = null,
} = {}) {
  const effEnv = env ?? process.env;
  const effHome = home || effEnv?.HOME || os.homedir();
  const rawRoot = typeof root === "string" && root.trim()
    ? root.trim()
    : typeof effEnv?.FACET_ROOT === "string" && effEnv.FACET_ROOT.trim()
      ? effEnv.FACET_ROOT.trim()
      : null;
  const effRoot = path.resolve(rawRoot || path.join(effHome, ".facet"));
  const nowMs = parseInstant(now) ?? Date.now();
  const policy = readRegistryPatrolPolicy({ file: policyFile, root: effRoot, env: effEnv, home: effHome });
  const policyOut = {
    file: policy.file,
    exists: policy.exists,
    enabled: policy.enabled,
    minIntervalMs: policy.minIntervalMs,
  };
  if (!policy.enabled) {
    return { schema: ADM_REGISTRY_PATROL_SCHEMA, ok: true, action: "disabled", at: isoOf(nowMs), policy: policyOut };
  }
  const effStateFile = stateFile || resolveRegistryPatrolStateFile({ root: effRoot, env: effEnv, home: effHome });
  const state = readRegistryPatrolState({ file: effStateFile, root: effRoot, env: effEnv, home: effHome });
  const lastRunAt = Number(state?.lastRunAt);
  if (policy.minIntervalMs > 0 && Number.isFinite(lastRunAt) && lastRunAt > 0 && nowMs - lastRunAt < policy.minIntervalMs) {
    return {
      schema: ADM_REGISTRY_PATROL_SCHEMA,
      ok: true,
      action: "throttled",
      at: isoOf(nowMs),
      nextAt: isoOf(lastRunAt + policy.minIntervalMs),
      policy: policyOut,
    };
  }
  const effPacksDir = packsDir
    ?? policy.packsDir
    ?? (typeof effEnv?.FACET_PACKS_DIR === "string" && effEnv.FACET_PACKS_DIR.trim() ? effEnv.FACET_PACKS_DIR.trim() : null)
    ?? defaultRepoPacksDir();
  if (!effPacksDir) {
    throw admError("ADM_PACKS_DIR_REQUIRED", "ADM registry patrol found no packs directory (policy.packsDir / FACET_PACKS_DIR / repo packs)");
  }
  const effStoreUrl = storeUrl
    ?? (typeof effEnv?.FACET_WORK_STORE_URL === "string" && effEnv.FACET_WORK_STORE_URL ? effEnv.FACET_WORK_STORE_URL : null);
  let ownedStore = null;
  let workStore = store;
  if (!workStore) {
    const effBackend = effStoreUrl
      ? "postgres"
      : typeof backend === "string" && backend
        ? backend
        : typeof effEnv?.FACET_WORK_STORE_BACKEND === "string" && effEnv.FACET_WORK_STORE_BACKEND
          ? effEnv.FACET_WORK_STORE_BACKEND
          : "auto";
    ownedStore = createWorkStore({ dir: path.join(effRoot, "work"), backend: effBackend, url: effStoreUrl });
    workStore = ownedStore;
  }
  try {
    const result = runAdmRegistryDiff({
      root: effRoot,
      space: space ?? (typeof effEnv?.FACET_WORK_SPACE === "string" && effEnv.FACET_WORK_SPACE.trim() ? effEnv.FACET_WORK_SPACE.trim() : "local"),
      store: workStore,
      packsDir: effPacksDir,
      probeSetFile,
      dropThreshold: policy.dropThreshold ?? ADM_DEFAULT_DROP_THRESHOLD,
      replayRatio: policy.replayRatio ?? ADM_DEFAULT_REPLAY_RATIO,
      deriveRetrain: !dryRun,
      dryRun: Boolean(dryRun),
      now: nowMs,
      env: effEnv,
      home: effHome,
    });
    const action = !result.changed
      ? "unchanged"
      : result.retrainCard?.derived
        ? "retrain_derived"
        : "checked";
    if (!dryRun) {
      writeJsonAtomic(effStateFile, {
        schema: ADM_REGISTRY_PATROL_STATE_SCHEMA,
        lastRunAt: nowMs,
        lastAction: action,
        lastRegistryDigest: result.registry?.digest ?? null,
        lastRetrainCardId: result.retrainCard?.derived ? result.retrainCard.cardId : null,
        updatedAt: isoOf(nowMs),
      });
    }
    return {
      schema: ADM_REGISTRY_PATROL_SCHEMA,
      ok: true,
      action,
      at: isoOf(nowMs),
      policy: policyOut,
      result,
    };
  } finally {
    if (ownedStore) ownedStore.close();
  }
}