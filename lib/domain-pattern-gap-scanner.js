// ── Domain pattern gap scanner (domain-pattern rollout → sprint candidates) ──
//
// A project that adopted a domain pattern pins it in `domain-pattern.yaml` and
// carries the scaffolded module dirs under
// `domains/<domain>/pattern-modules/<patternId>/<moduleId>/`.
//
// The generic gap scanner (lib/goal-loop-scanner.js) only knows
// `openspec/changes` and `product-blueprints/*.yaml` — an adopted project
// repo has neither. Its real gaps live in `auditProjectPattern`
// (lib/domain-pattern-rollout.js): pending modules (`module-pending`), missing
// platform bindings (`platform-binding-missing`) and the pending verification
// gates. This scanner turns those audit gaps into goal candidates so the
// orchestration-solution mode can shape an adopted project repo the same way
// it shapes this repository's own domains.
//
// Read-only, deterministic, no network. Tests: lib/domain-pattern-gap-scanner.test.mjs

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { normalizeCandidate } from "./goal-loop.js";
import { ADOPTION_FILE, auditProjectPattern } from "./domain-pattern-rollout.js";

export const DOMAIN_PATTERN_GAP_SCAN_SCHEMA = "domain-pattern-gap-scan/v1";

const DEFAULT_PATTERN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function readAdoptionManifest(projectRoot) {
  const file = path.join(projectRoot, ADOPTION_FILE);
  if (!fs.existsSync(file)) return { exists: false, domain: null, patternPin: null, error: null };
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { exists: true, domain: null, patternPin: null, error: `domain-pattern.yaml 无法解析：${error.message}` };
  }
  const domain = typeof doc?.domain === "string" ? doc.domain.trim() : null;
  const patternPin = typeof doc?.pattern === "string" ? doc.pattern.trim() : null;
  if (!domain || !patternPin) {
    return { exists: true, domain, patternPin, error: "domain-pattern.yaml 缺 domain 或 pattern" };
  }
  return { exists: true, domain, patternPin, error: null };
}

// The audit reports module state but not the pattern's per-module `uses`
// (declared platform capabilities). Read the pinned pattern doc once so the
// candidate can tell the worker which capabilities its module must bind.
function loadPatternModules(patternRoot, patternId, version) {
  const file = path.join(patternRoot, "docs", "domain-patterns", "patterns", `${patternId}@${version}.yaml`);
  try {
    const doc = yaml.load(fs.readFileSync(file, "utf8"));
    const list = Array.isArray(doc?.modules) ? doc.modules : [];
    return new Map(list.filter((m) => isPlainObject(m) && typeof m.id === "string").map((m) => [m.id, m]));
  } catch {
    return new Map();
  }
}

// capability → canonical platform implementation paths (from the platform
// capability registry). Used only as a hint in candidate evidence so a worker
// can point platform_bindings evidence at a real implementation file.
function loadPlatformCapabilityPaths(patternRoot) {
  const file = path.join(patternRoot, "docs", "domain-patterns", "platform-capabilities.yaml");
  const out = new Map();
  try {
    const doc = yaml.load(fs.readFileSync(file, "utf8"));
    const caps = isPlainObject(doc?.capabilities) ? doc.capabilities : {};
    for (const [name, cap] of Object.entries(caps)) {
      const impls = Array.isArray(cap?.implementations) ? cap.implementations : [];
      const paths = impls.map((i) => (typeof i?.path === "string" ? i.path : null)).filter(Boolean);
      if (paths.length) out.set(name, paths);
    }
  } catch {
    /* registry unreadable: evidence hint is optional */
  }
  return out;
}

function moduleCandidate({ audit, module, meta, patternRoot }) {
  const domain = audit.domain;
  const patternId = audit.pattern.id;
  const patternVersion = audit.pattern.version;
  const uses = Array.isArray(meta.uses) ? meta.uses.map(String) : [];
  const capabilityPaths = loadPlatformCapabilityPaths(patternRoot);
  const evidence = [
    `domain-pattern.yaml 钉住 ${patternId}@${patternVersion}（domain ${domain}）`,
    `模块 ${module.moduleId}（kind=${module.kind}）：${module.responsibility || "（无责任描述）"}`,
    `模块目录：${module.dir}`,
    ...(uses.length ? [`模块声明的平台能力（写入 platform_bindings 的 capability）：${uses.join("、")}`] : []),
    ...uses.map((cap) => {
      const p = capabilityPaths.get(cap);
      return p ? `平台能力 ${cap} 的登记实现路径：${p.join("、")}` : null;
    }).filter(Boolean),
    `当前实现状态：implementation.state=${module.implementation.state}${module.implementation.reason ? `（${module.implementation.reason}）` : ""}`,
    ...audit.gaps.filter((g) => g.moduleId === module.moduleId).map((g) => `缺口：${g.detail}`),
    `交付：在 ${module.dir}/implementation.json 登记真实实现证据（schema domain-pattern-module-implementation/v1，status=implemented，domain=${domain}，pattern=${patternId}，module=${module.moduleId}，evidence 为 path:<本项目真实存在的代码或测试文件>，platform_bindings 按上面的 capability 名称逐项给出 evidence）`,
    `验收：node ${path.join(patternRoot, "scripts", "domain-pattern-rollout.mjs")} audit --domain ${domain} --project . --repo ${patternRoot} --json → 该模块 implementation.state=implemented，对应 module-pending 缺口消失`,
  ];
  return normalizeCandidate({
    id: `domain-pattern:${domain}:${module.moduleId}`.slice(0, 80),
    title: `补齐领域范式模块：${domain}/${patternId}/${module.moduleId}`,
    evidence,
    value: 8,
    riskReduction: 4,
    cost: Math.max(1, Number(meta.artifacts?.length || 0) / 2 || 1),
    acceptance: [
      `${module.dir}/implementation.json 存在且 status=implemented，evidence 指向的仓库文件真实存在`,
      `domain-pattern-rollout audit 中模块 ${module.moduleId} 的 implementation.state=implemented（module-pending 缺口消失）`,
      "本包改动相关的项目测试真实通过（命令与输出写入变更摘要）",
    ],
    scope: [`${module.dir}/`],
    metadata: {
      source: "domain_pattern",
      domain,
      pattern: patternId,
      patternVersion,
      moduleId: module.moduleId,
      moduleKind: module.kind,
      ...(uses.length ? { uses } : {}),
    },
  });
}

function bindingsCandidate({ audit }) {
  const domain = audit.domain;
  const patternId = audit.pattern.id;
  const missing = Array.isArray(audit.platformBindings?.missing) ? audit.platformBindings.missing : [];
  const requirements = Array.isArray(audit.platformBindings?.required) ? audit.platformBindings.required : [];
  const evidence = [
    `domain ${domain} / ${patternId}@${audit.pattern.version}：平台能力 required ${requirements.length} 项，绑定还有 ${missing.length} 项没有已实现模块的绑定证据`,
    ...(requirements.length ? [`平台必需能力：${requirements.join("、")}`] : []),
    ...missing.map((cap) => `缺平台绑定：${cap}`),
    `在已实现模块的 implementation.json 的 platform_bindings 中为这些 capability 逐项补上绑定证据（evidence 指向真实实现路径）`,
    `验收：node audit --domain ${domain} --project . --repo <pattern-root> --json → platformBindings.missing 为空`,
  ];
  return normalizeCandidate({
    id: `domain-pattern:${domain}:bindings`.slice(0, 80),
    title: `补齐平台能力绑定：${domain}/${patternId}（缺 ${missing.length} 项）`,
    evidence,
    value: 6,
    riskReduction: 3,
    cost: 1,
    acceptance: [
      "platform_bindings 的每条必需 capability 都有指向真实实现路径的 evidence",
      "domain-pattern-rollout audit 中 platformBindings.missing 为空",
    ],
    scope: [`domains/${domain}/pattern-modules/${patternId}/`],
    metadata: { source: "domain_pattern", domain, pattern: patternId, patternVersion: audit.pattern.version, kind: "bindings", missing },
  });
}

/**
 * Scan an adopted project repo's domain-pattern rollout gaps as goal candidates.
 *
 * @param {object} opts
 * @param {string} opts.repoRoot project repo root (must exist)
 * @param {string|null} [opts.root] FACET repo root holding docs/domain-patterns
 * @param {string[]} [opts.excludeIds] candidate ids already known (skipped)
 * @param {number} [opts.limit=200] max candidates returned (0 = unlimited)
 */
export function scanDomainPatternGaps({
  repoRoot,
  root = null,
  excludeIds = [],
  limit = 200,
} = {}) {
  const projectRoot = path.resolve(String(repoRoot ?? "").trim() || ".");
  const patternRoot = path.resolve(String(root ?? process.env.FACET_DOMAIN_PATTERN_ROOT ?? DEFAULT_PATTERN_ROOT));
  const excluded = new Set((Array.isArray(excludeIds) ? excludeIds : []).map(String));
  const max = Number.isInteger(Number(limit)) && Number(limit) >= 0 ? Number(limit) : 200;
  const adoption = readAdoptionManifest(projectRoot);
  const baseStats = {
    applicable: Boolean(adoption.exists),
    domain: adoption.domain,
    pattern: adoption.patternPin,
    modulesTotal: 0,
    modulesPending: 0,
    bindingsMissing: 0,
    verificationPending: 0,
    total: 0,
    skippedExisting: 0,
    returned: 0,
    error: adoption.error || null,
  };
  if (!adoption.exists) {
    return { schema: DOMAIN_PATTERN_GAP_SCAN_SCHEMA, repoRoot: projectRoot, candidates: [], stats: baseStats };
  }
  if (adoption.error) {
    return { schema: DOMAIN_PATTERN_GAP_SCAN_SCHEMA, repoRoot: projectRoot, candidates: [], stats: baseStats };
  }
  const audit = auditProjectPattern({
    root: patternRoot,
    project: projectRoot,
    domain: adoption.domain,
    patternPin: adoption.patternPin,
  });
  if (audit.error) {
    return {
      schema: DOMAIN_PATTERN_GAP_SCAN_SCHEMA,
      repoRoot: projectRoot,
      candidates: [],
      stats: { ...baseStats, error: audit.error },
    };
  }
  const patternModules = loadPatternModules(patternRoot, audit.pattern.id, audit.pattern.version);
  const candidates = [];
  const pendingModules = (audit.modules ?? []).filter((m) => m?.implementation?.state !== "implemented");
  for (const module of pendingModules) {
    // A missing/stale/blocked scaffold file is a precondition of the same
    // module: one module candidate owns both (worker can re-run apply to
    // refresh the managed scaffold, then register the real evidence).
    candidates.push(moduleCandidate({
      audit,
      module,
      meta: patternModules.get(module.moduleId) ?? {},
      patternRoot,
    }));
  }
  const missingBindings = Array.isArray(audit.platformBindings?.missing) ? audit.platformBindings.missing : [];
  // A leftover-bindings packet only makes sense once every module is
  // implemented: while modules are still pending, the per-module packets own
  // their own platform_bindings entries (one owner per file).
  if (missingBindings.length > 0 && pendingModules.length === 0) {
    candidates.push(bindingsCandidate({ audit }));
  }
  const stats = {
    ...baseStats,
    modulesTotal: audit.counts?.modulesTotal ?? 0,
    modulesPending: audit.counts?.modulesPending ?? 0,
    bindingsMissing: audit.counts?.platformBindingsMissing ?? 0,
    verificationPending: audit.counts?.verificationPending ?? 0,
    total: candidates.length,
  };
  const fresh = candidates.filter((c) => !excluded.has(c.id));
  stats.skippedExisting = candidates.length - fresh.length;
  const limited = max === 0 ? fresh : fresh.slice(0, max);
  stats.returned = limited.length;
  return { schema: DOMAIN_PATTERN_GAP_SCAN_SCHEMA, repoRoot: projectRoot, candidates: limited, stats };
}

export default { DOMAIN_PATTERN_GAP_SCAN_SCHEMA, scanDomainPatternGaps };
