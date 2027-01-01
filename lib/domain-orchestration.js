// ── Domain Orchestration Solution (领域编排解决模式) deterministic runtime ────
//
// The orchestration layer binds the six pattern modules
// (goal-contract / packet-partition / acp-parallel-dispatch /
// verification-bindings / narrative-memory / self-iteration) to real Tide/Facet
// primitives: ready blueprint acceptance, per-domain verification binding
// fragments, solution instances and declarative pattern gates.
//
//   evaluateDomainOrchestration  — one domain's orchestration readiness
//   evaluateAllDomains           — all pinned domains
//   planDomainOrchestration      — deterministic <=18-slot ACP packet plan
//   renderOrchestrationReport    — human-readable summary

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { findSolutionInstance, loadPatternMap, verifyDomainPattern } from "./domain-pattern.js";
import { loadVerificationManifestDocument } from "./tide-verification-manifest.js";

export const DOMAIN_ORCHESTRATION_SCHEMA = "domain-orchestration-report/v1";
export const DOMAIN_ORCHESTRATION_PLAN_SCHEMA = "domain-orchestration-plan/v1";
export const ORCHESTRATION_PATTERN_ID = "orchestration-solution";
export const ORCHESTRATION_PATTERN_VERSION = "1.0.0";
export const ORCHESTRATION_TARGET_VERSION = "0.4.0";
// 领域编排最低范式版本（0.4.0 引入编排模块与门；0.5.0 起仍兼容）。
function orchestrationPinVersion(pin) {
  const m = /^[a-z0-9][a-z0-9-]*@(\d+)\.(\d+)\.(\d+)$/.exec(String(pin || ""));
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}
function satisfiesOrchestrationTarget(pin) {
  const v = orchestrationPinVersion(pin);
  const t = orchestrationPinVersion(`x@${ORCHESTRATION_TARGET_VERSION}`);
  if (!v || !t) return false;
  return v.major > t.major
    || (v.major === t.major && v.minor > t.minor)
    || (v.major === t.major && v.minor === t.minor && v.patch >= t.patch);
}
export const ORCHESTRATION_CAPABILITIES = Object.freeze([
  "domain-pattern-engine",
  "orchestration-mode",
  "sprint-packetization",
  "acp-dispatch-policy",
  "verification-bindings",
  "work-narrative",
  "goal-gap-scan",
]);
export const ORCHESTRATION_KEYWORDS = Object.freeze(["编排", "长程", "自迭代", "并行", "证据", "验收"]);

function readYaml(file) {
  return yaml.load(fs.readFileSync(file, "utf8"));
}

function isObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function completeAcceptance(story) {
  const acc = Array.isArray(story?.acceptance) ? story.acceptance : [];
  return acc.length > 0 && acc.every((a) => isObject(a) && typeof a.given === "string" && a.given.trim()
    && typeof a.when === "string" && a.when.trim() && typeof a.then === "string" && a.then.trim());
}

function storyText(story) {
  const out = [story?.title, story?.i_want, story?.so_that];
  for (const a of Array.isArray(story?.acceptance) ? story.acceptance : []) {
    out.push(a?.given, a?.when, a?.then);
  }
  return out.filter((v) => typeof v === "string").join(" ");
}

export function loadOrchestrationMap({ root = process.cwd() } = {}) {
  const loaded = loadPatternMap({ root });
  const domains = isObject(loaded?.map?.domains) ? loaded.map.domains : {};
  return Object.keys(domains).sort().map((domain) => ({
    domain,
    line: domains[domain]?.line ?? null,
    state: domains[domain]?.state ?? null,
    pin: domains[domain]?.pattern ?? null,
  }));
}

/** Canonical validation of the merged verification manifest (root + fragments). */
export function loadOrchestrationBindings({ root = process.cwd() } = {}) {
  const loaded = loadVerificationManifestDocument({ workspace: root });
  const errors = [...loaded.errors];
  const bindings = Array.isArray(loaded.raw?.bindings) ? loaded.raw.bindings : [];
  const ids = new Set();
  const scenarios = new Set();
  const blueprintCache = new Map();
  const ok = [];
  for (let i = 0; i < bindings.length; i += 1) {
    const b = bindings[i];
    const at = `bindings[${i}]`;
    if (!isObject(b)) { errors.push(`${at}: must be an object`); continue; }
    if (typeof b.id === "string" && b.id.trim()) {
      if (ids.has(b.id)) errors.push(`${at}.id: duplicate ${b.id}`);
      ids.add(b.id);
    } else errors.push(`${at}.id: required`);
    const bpRel = String(b.blueprint || "").replace(/\\/g, "/");
    if (!bpRel || !fs.existsSync(path.join(root, bpRel))) {
      errors.push(`${at}.blueprint: missing ${bpRel}`);
      continue;
    }
    if (!blueprintCache.has(bpRel)) blueprintCache.set(bpRel, readYaml(path.join(root, bpRel)));
    const bp = blueprintCache.get(bpRel);
    const stories = Array.isArray(bp?.user_stories) ? bp.user_stories : [];
    const story = stories.find((s) => s?.id === b.story);
    const scenario = Array.isArray(story?.acceptance) ? story.acceptance.find((a) => a?.id === b.scenario) : null;
    if (!story) errors.push(`${at}.story: ${b.story} not found in ${bpRel}`);
    if (!scenario) errors.push(`${at}.scenario: ${b.scenario} not found in ${b.story}`);
    const key = `${bpRel}\0${b.story}\0${b.scenario}`;
    if (scenarios.has(key)) errors.push(`${at}: duplicate scenario binding ${b.story}.${b.scenario}`);
    scenarios.add(key);
    const tests = Array.isArray(b.tests) ? b.tests : [];
    if (tests.length === 0) errors.push(`${at}.tests: at least one test selector required`);
    for (const t of tests) {
      if (!isObject(t) || !["node", "playwright"].includes(t.kind)) {
        errors.push(`${at}.tests: kind node|playwright required`);
        continue;
      }
      const file = String(t.file || "").replace(/\\/g, "/");
      if (!file || !fs.existsSync(path.join(root, file))) errors.push(`${at}.tests.file: missing ${file}`);
    }
    ok.push({ ...b, blueprintRel: bpRel, fragmentCount: loaded.fragments.length });
  }
  return { ok: errors.length === 0, errors, bindings: ok, fragments: loaded.fragments };
}

function blueprintOf(root, domain) {
  const file = path.join(root, "product-blueprints", `${domain}.yaml`);
  return fs.existsSync(file) ? { file, doc: readYaml(file) } : null;
}

/**
 * Evaluate one pinned domain against the >=0.4.0 orchestration solution contract.
 * Every check is deterministic and reads real workspace artifacts; no self-report.
 */
export function evaluateDomainOrchestration(domain, { root = process.cwd(), bindings = null } = {}) {
  const mapRows = loadOrchestrationMap({ root });
  const entry = mapRows.find((r) => r.domain === domain);
  const blueprint = blueprintOf(root, domain);
  const manifest = bindings || loadOrchestrationBindings({ root });
  const checks = [];
  const add = (id, ok, detail) => checks.push({ id, ok, detail });

  if (!entry) add("domain-pinned", false, `${domain} 未在 domain-pattern-map.yaml 登记`);
  else add("domain-pinned", true, `${entry.line} / ${entry.state} / ${entry.pin}`);

  const pin = blueprint?.doc?.pattern || null;
  const pinOk = Boolean(entry && pin === entry.pin && satisfiesOrchestrationTarget(pin));
  add("pin-0.4.0", pinOk, `map=${entry?.pin ?? "-"} blueprint=${pin ?? "-"} expected=*@>=${ORCHESTRATION_TARGET_VERSION}`);

  const ready = (Array.isArray(blueprint?.doc?.user_stories) ? blueprint.doc.user_stories : [])
    .filter((s) => s?.status === "ready" || s?.status === "verified");
  const longHorizon = ready.filter((s) => completeAcceptance(s)
    && ORCHESTRATION_KEYWORDS.some((k) => storyText(s).includes(k)));
  add("orchestration-story-ready", longHorizon.length >= 3,
    `命中 ${longHorizon.length}/3 条 ready 长程编排故事（完整 Given/When/Then）`);

  const domainBindings = manifest.bindings.filter((b) => b.blueprintRel === `product-blueprints/${domain}.yaml`);
  const validBindings = domainBindings.filter((b) => longHorizon.some((s) => s.id === b.story)
    && manifest.errors.length === 0);
  add("verification-bindings", validBindings.length >= 2 && manifest.errors.length === 0,
    `${validBindings.length}/2 条绑定指向长程编排故事；清单错误 ${manifest.errors.length}`);

  const instance = findSolutionInstance(root, domain);
  const hasScope = Array.isArray(blueprint?.doc?.out_of_scope) && blueprint.doc.out_of_scope.length > 0;
  const hasPatrol = fs.existsSync(path.join(root, "scripts", "domain-docs-patrol.mjs"));
  add("solution-instance-healthy", Boolean(instance && hasScope && hasPatrol),
    `instance=${instance ? path.relative(root, instance.file) : "-"} scope=${hasScope} patrol=${hasPatrol}`);

  const gateReport = verifyDomainPattern({ root, domain });
  const gateRows = Array.isArray(gateReport?.gates) ? gateReport.gates : [];
  const gateGap = gateRows.filter((g) => g.status !== "pass");
  add("pattern-gates", gateRows.length > 0 && gateGap.length === 0,
    `${gateRows.length - gateGap.length}/${gateRows.length} 声明式范式门通过`);

  return {
    domain,
    line: entry?.line ?? null,
    pin,
    ok: checks.every((c) => c.ok),
    checks,
    gaps: checks.filter((c) => !c.ok).map((c) => c.id),
    stories: longHorizon.map((s) => s.id),
    bindings: validBindings.map((b) => b.id),
    solutionInstance: instance ? path.relative(root, instance.file) : null,
    gates: gateRows,
  };
}

export function evaluateAllDomains({ root = process.cwd() } = {}) {
  const bindings = loadOrchestrationBindings({ root });
  const rows = loadOrchestrationMap({ root }).map((r) => evaluateDomainOrchestration(r.domain, { root, bindings }));
  const domains = rows.length;
  return {
    schema: DOMAIN_ORCHESTRATION_SCHEMA,
    domains,
    ok: rows.filter((r) => r.ok).length,
    gap: rows.filter((r) => !r.ok).length,
    checksPass: rows.reduce((n, r) => n + r.checks.filter((c) => c.ok).length, 0),
    checksTotal: rows.reduce((n, r) => n + r.checks.length, 0),
    manifestOk: bindings.ok,
    manifestBindings: bindings.bindings.length,
    manifestErrors: bindings.errors,
    rows,
  };
}

/** Deterministic ACP packet plan with disjoint story + binding-fragment ownership. */
export function planDomainOrchestration(domain, { root = process.cwd(), maxSlots = 18 } = {}) {
  const report = evaluateDomainOrchestration(domain, { root });
  const blueprint = blueprintOf(root, domain);
  const ready = (Array.isArray(blueprint?.doc?.user_stories) ? blueprint.doc.user_stories : [])
    .filter((s) => (s?.status === "ready" || s?.status === "verified")
      && ORCHESTRATION_KEYWORDS.some((k) => storyText(s).includes(k)));
  const targets = report.stories.length > 0
    ? (blueprint.doc.user_stories || []).filter((s) => report.stories.includes(s.id))
    : ready;
  const items = [
    ...targets.map((s) => ({ kind: "story", id: s.id, title: s.title, acceptance: (s.acceptance || []).map((a) => a.id) })),
    ...report.gaps.map((g) => ({ kind: "gate-gap", id: `gap-${domain}-${g}`, title: `闭合 ${g}`, acceptance: [] })),
  ];
  const slots = Math.max(1, Math.min(Number(maxSlots) || 18, 18));
  const packets = items.slice(0, slots).map((item, i) => ({
    packetId: `pkt-${domain}-${String(i + 1).padStart(2, "0")}`,
    slot: i + 1,
    kind: item.kind,
    target: item.id,
    title: item.title,
    owns: {
      stories: item.kind === "story" ? [item.id] : [],
      bindingFragment: `verification/bindings/${domain}-${item.id}.yaml`,
    },
    acceptance: item.acceptance,
    verifyCommands: [
      "node scripts/domain-orchestration.mjs verify --all --strict",
      "node scripts/tide-verification.mjs validate",
    ],
  }));
  return {
    schema: DOMAIN_ORCHESTRATION_PLAN_SCHEMA,
    domain,
    pin: report.pin,
    maxSlots: slots,
    packetCount: packets.length,
    remaining: items.length - packets.length,
    ok: report.ok,
    gaps: report.gaps,
    packets,
  };
}

export function renderOrchestrationReport(report) {
  const lines = [
    `领域编排解决模式巡检：domains=${report.domains} ok=${report.ok} gap=${report.gap} checks=${report.checksPass}/${report.checksTotal}`,
    `验证绑定清单：ok=${report.manifestOk} bindings=${report.manifestBindings} errors=${report.manifestErrors.length}`,
  ];
  for (const row of report.rows.filter((r) => !r.ok)) {
    lines.push(`  ✘ ${row.domain}: ${row.gaps.join(", ")}`);
  }
  return lines.join("\n");
}
