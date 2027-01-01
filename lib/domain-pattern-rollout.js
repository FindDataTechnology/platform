// ── Domain Pattern Project Rollout (领域范式跨项目落地/批量推广) ─────────────
//
// The in-repo constructor in lib/domain-pattern.js governs this repository's
// own product blueprints/pins. This module is the companion for *existing
// related project repositories*: a project pins a pattern in its root
// `domain-pattern.yaml`, the central standard materializes a managed contract
// and module scaffolds into that project, and an audit reports what is still
// missing without ever faking implementation evidence.
//
//   auditProjectPattern        — audit one existing project against a pattern
//   applyProjectPattern        — dry-run by default; --write bootstraps/upgrades
//                                the project pin + managed contract/scaffolds
//   loadProjectPortfolio       — load the related-project portfolio manifest
//   rolloutDomainPatterns      — audit/apply many related projects in one pass
//   renderRolloutReportMarkdown— human-readable portfolio roll-out report
//
// No network, no model calls. Tests: lib/domain-pattern-rollout.test.mjs.

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  checkManagedWrite,
  loadPatternDocs,
  loadPatternMap,
  parsePatternPin,
  renderManagedFile,
} from "./domain-pattern.js";

export const DOMAIN_PATTERN_ADOPTION_SCHEMA = "domain-pattern-adoption/v1";
export const DOMAIN_PATTERN_PROJECT_AUDIT_SCHEMA = "domain-pattern-project-audit/v1";
export const DOMAIN_PATTERN_PROJECT_APPLY_SCHEMA = "domain-pattern-project-apply/v1";
export const DOMAIN_PATTERN_PROJECT_PORTFOLIO_SCHEMA = "domain-pattern-project-portfolio/v1";
export const DOMAIN_PATTERN_PROJECT_ROLLOUT_SCHEMA = "domain-pattern-project-rollout/v1";
export const ADOPTION_FILE = "domain-pattern.yaml";

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER_RE = /^\d+\.\d+\.\d+$/;
const CONTRACT_MODULE_ID = "_contract";

function isObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function compareSemver(a, b) {
  const pa = String(a).split(".").map(Number);
  const pb = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) < (pb[i] || 0) ? -1 : 1;
  }
  return 0;
}

function todayIsoDate() {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function toPosix(p) {
  return p.split(path.sep).join("/");
}

function projectModuleDir(projectRoot, domain, patternId, moduleId) {
  return path.join(projectRoot, "domains", domain, "pattern-modules", patternId, moduleId);
}

function latestPatternVersions(docs) {
  const latest = new Map();
  for (const { doc } of docs) {
    if (!isObject(doc) || !nonEmptyString(doc.id) || !SEMVER_RE.test(String(doc.version))) continue;
    const prev = latest.get(doc.id);
    if (!prev || compareSemver(doc.version, prev) > 0) latest.set(doc.id, String(doc.version));
  }
  return latest;
}

function findPatternDoc(docs, id, version) {
  return docs.find((d) => d.doc?.id === id && d.doc?.version === version)?.doc || null;
}

function moduleSkeletonReadme({ domain, pattern, module }) {
  const artifacts = Array.isArray(module.artifacts) ? module.artifacts : [];
  return [
    `# ${domain} / ${pattern.id} / ${module.id}`,
    "",
    `> 由领域范式构造器创建（pattern ${pattern.id}@${pattern.version}，module kind=${module.kind}）。`,
    "> 本文件只在缺失时创建，已存在不覆盖，请在此补充实现说明、接口约定与证据。",
    "",
    `- 责任：${module.responsibility || ""}`,
    ...(Array.isArray(module.uses) && module.uses.length > 0 ? [`- 平台能力绑定：${module.uses.join("、")}`] : []),
    `- 产出物清单：`,
    ...artifacts.map((a) => `  - [ ] ${a}`),
    "",
  ].join("\n");
}

function moduleManifestText({ domain, pattern, module }) {
  const payload = {
    schema: "domain-pattern-module/v1",
    domain,
    pattern: { id: pattern.id, version: pattern.version },
    module: module.id,
    kind: module.kind,
    responsibility: module.responsibility || "",
    artifacts: Array.isArray(module.artifacts) ? module.artifacts : [],
    status: "pending",
  };
  return renderManagedFile({
    patternId: pattern.id,
    version: pattern.version,
    moduleId: module.id,
    body: `export default ${JSON.stringify(payload, null, 2)};\n`,
  });
}

function moduleContractText({ domain, pattern }) {
  const payload = {
    schema: "domain-pattern-contract/v1",
    domain,
    pattern: { id: pattern.id, version: pattern.version, name: pattern.name || "" },
    applies_when: Array.isArray(pattern.applies_when) ? pattern.applies_when : [],
    blueprint_requires: Array.isArray(pattern.blueprint_requires) ? pattern.blueprint_requires : [],
    frontend: isObject(pattern.frontend) ? pattern.frontend : {},
    abilities: isObject(pattern.abilities) ? pattern.abilities : {},
    data_integration: Array.isArray(pattern.data_integration) ? pattern.data_integration : [],
    platform_bindings: isObject(pattern.platform_bindings) ? pattern.platform_bindings : null,
    verification: (Array.isArray(pattern.verification) ? pattern.verification : []).map((v) => ({ id: v?.id, gate: v?.gate })),
    patrol: Array.isArray(pattern.patrol) ? pattern.patrol : [],
    migrations: pattern.migrations ?? [],
  };
  return renderManagedFile({
    patternId: pattern.id,
    version: pattern.version,
    moduleId: CONTRACT_MODULE_ID,
    body: `export default ${JSON.stringify(payload, null, 2)};\n`,
  });
}

function readAdoptionManifest(projectRoot) {
  const file = path.join(projectRoot, ADOPTION_FILE);
  if (!fs.existsSync(file)) return { exists: false, file, doc: null, pin: null, error: null };
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { exists: true, file, doc: null, pin: null, error: `domain-pattern.yaml 无法解析：${error.message}` };
  }
  if (!isObject(doc) || doc.schema !== DOMAIN_PATTERN_ADOPTION_SCHEMA) {
    return { exists: true, file, doc: null, pin: null, error: `domain-pattern.yaml 必须是 ${DOMAIN_PATTERN_ADOPTION_SCHEMA}` };
  }
  if (!nonEmptyString(doc.domain) || !ID_RE.test(doc.domain)) {
    return { exists: true, file, doc: null, pin: null, error: "domain-pattern.yaml 缺合法 domain" };
  }
  const pin = parsePatternPin(doc.pattern);
  if (!pin) return { exists: true, file, doc: null, pin: null, error: "domain-pattern.yaml 缺合法 pattern: <id>@<version>" };
  return { exists: true, file, doc, pin, error: null };
}

function renderAdoptionManifest(doc) {
  return yaml.dump(doc, { lineWidth: -1, noRefs: true, sortKeys: false });
}

function probeProjectFacts(projectRoot) {
  const has = (rel) => fs.existsSync(path.join(projectRoot, rel));
  const workflows = (() => {
    const dir = path.join(projectRoot, ".github", "workflows");
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((n) => /\.ya?ml$/.test(n)).map((n) => `.github/workflows/${n}`).sort();
  })();
  return {
    readme: has("README.md") || has("README.zh-CN.md"),
    packageJson: has("package.json"),
    pyproject: has("pyproject.toml"),
    goModule: has("go.mod"),
    cargo: has("Cargo.toml"),
    dockerfile: has("Dockerfile"),
    tests: ["test", "tests", "__tests__", "e2e"].filter(has),
    workflows,
    hasCi: workflows.length > 0,
    hasOpenspec: has("openspec"),
    hasTideVerification: has("verification/verification.yaml"),
    hasBlueprint: has("product-blueprints"),
  };
}

function parseEvidenceEntry(projectRoot, entry) {
  if (!nonEmptyString(entry)) return { kind: "invalid", ok: false, raw: entry };
  const raw = entry.trim();
  if (raw.startsWith("story:")) return { kind: "story", ok: raw.length > "story:".length, raw };
  if (raw.startsWith("external:")) return { kind: "external", ok: raw.length > "external:".length, raw };
  const rel = raw.startsWith("path:") ? raw.slice("path:".length).trim() : raw;
  if (!rel) return { kind: "path", ok: false, raw };
  if (rel.startsWith("../")) return { kind: "external", ok: rel.length > 3, raw };
  return { kind: "path", ok: fs.existsSync(path.resolve(projectRoot, rel)), raw };
}

function evaluateProjectModule({ projectRoot, domain, module, patternDoc, patternId }) {
  const dir = projectModuleDir(projectRoot, domain, patternId, module.id);
  const relDir = toPosix(path.relative(projectRoot, dir));
  const fileName = module.kind === "generated" ? "manifest.mjs" : "README.md";
  const absFile = path.join(dir, fileName);
  const exists = fs.existsSync(absFile);
  let fileStatus = exists ? "present" : "missing";
  let reason = null;
  if (module.kind === "generated" && exists) {
    const text = fs.readFileSync(absFile, "utf8");
    const desired = moduleManifestText({ domain, pattern: patternDoc, module });
    const guard = checkManagedWrite({ existingText: text, patternId, version: patternDoc.version, moduleId: module.id });
    if (!guard.allowed) {
      fileStatus = "blocked";
      reason = guard.reason;
    } else if (text !== desired) {
      fileStatus = "stale";
    }
  }
  // Implementation evidence is always hand-written (never fabricated by scaffold).
  const implFile = path.join(dir, "implementation.json");
  let impl = { state: "pending", doc: null };
  if (fs.existsSync(implFile)) {
    try {
      const doc = JSON.parse(fs.readFileSync(implFile, "utf8"));
      if (!isObject(doc) || doc.status !== "implemented") {
        impl = { state: "pending", doc };
      } else {
        const entries = Array.isArray(doc.evidence) ? doc.evidence : [];
        const checked = entries.map((e) => parseEvidenceEntry(projectRoot, e));
        const bindings = Array.isArray(doc.platform_bindings) ? doc.platform_bindings : [];
        const bindingsOk =
          bindings.length === 0 ||
          bindings.every((b) => isObject(b) && nonEmptyString(b.capability) && Array.isArray(b.evidence) && b.evidence.length > 0);
        impl = entries.length > 0 && checked.every((e) => e.ok) && bindingsOk
          ? { state: "implemented", doc }
          : { state: "pending", doc, reason: "implementation.json 证据为空或无效" };
      }
    } catch (error) {
      impl = { state: "pending", doc: null, reason: `implementation.json 无法解析：${error.message}` };
    }
  }
  return {
    moduleId: module.id,
    kind: module.kind,
    responsibility: module.responsibility || "",
    dir: relDir,
    file: toPosix(path.join(relDir, fileName)),
    fileStatus,
    ...(reason ? { reason } : {}),
    implementation: impl,
  };
}

function resolveTarget({ root, domain, patternPin }) {
  const { docs, errors } = loadPatternDocs({ root });
  if (errors.length > 0) return { error: `范式目录无法读取：${errors[0].message}` };
  const { map, error: mapError } = loadPatternMap({ root });
  if (mapError) return { error: `领域范式对照表不可用：${mapError.message}` };
  const row = isObject(map?.domains) ? map.domains[domain] : null;
  const pinText = patternPin || row?.pattern || null;
  const pin = parsePatternPin(pinText);
  if (!pin) return { error: `领域 ${domain} 未在对照表声明合法 pattern，且未提供 --pattern <id@version>` };
  const doc = findPatternDoc(docs, pin.id, pin.version);
  if (!doc) return { error: `找不到范式 ${pin.id}@${pin.version}` };
  return { docs, latest: latestPatternVersions(docs), pin, doc, row };
}

/**
 * Audit one existing project repository against a pattern (read-only).
 */
export function auditProjectPattern({ root = process.cwd(), project, domain, patternPin = null } = {}) {
  const schema = DOMAIN_PATTERN_PROJECT_AUDIT_SCHEMA;
  if (!nonEmptyString(project)) return { schema, ok: false, error: "缺少 --project <dir>" };
  if (!nonEmptyString(domain) || !ID_RE.test(domain)) return { schema, ok: false, error: "缺少合法 --domain <id>" };
  const projectRoot = path.resolve(project);
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
    return { schema, ok: false, error: `项目目录不存在：${projectRoot}`, project: projectRoot, domain };
  }
  const resolved = resolveTarget({ root, domain, patternPin });
  if (resolved.error) return { schema, ok: false, error: resolved.error, project: projectRoot, domain };
  const { docs, latest, pin: targetPin, doc: targetDoc } = resolved;
  const manifest = readAdoptionManifest(projectRoot);
  if (manifest.error) {
    return { schema, ok: false, error: manifest.error, project: projectRoot, domain };
  }
  const actualPin = manifest.pin;
  const actualDoc = actualPin ? findPatternDoc(docs, actualPin.id, actualPin.version) : null;
  let effectivePin = actualPin || targetPin;
  let effectiveDoc = actualDoc || targetDoc;
  if (!effectiveDoc) {
    return { schema, ok: false, error: `找不到项目 pin 对应范式 ${effectivePin.id}@${effectivePin.version}`, project: projectRoot, domain };
  }
  const gaps = [];
  if (!manifest.exists) {
    gaps.push({ kind: "adoption-manifest-missing", detail: `缺少 ${ADOPTION_FILE}（应 pin ${targetPin.id}@${targetPin.version}）` });
  } else if (actualPin.id !== targetPin.id || actualPin.version !== targetPin.version) {
    gaps.push({
      kind: "pattern-outdated",
      detail: `项目 pin ${actualPin.id}@${actualPin.version} 与目标 ${targetPin.id}@${targetPin.version} 不一致`,
      actual: `${actualPin.id}@${actualPin.version}`,
      target: `${targetPin.id}@${targetPin.version}`,
    });
  }
  if (actualPin && latest.has(actualPin.id)) {
    const latestVer = latest.get(actualPin.id);
    if (compareSemver(actualPin.version, latestVer) < 0) {
      // avoid duplicate gap if target is already a newer pin
      if (!gaps.some((g) => g.kind === "pattern-outdated")) {
        gaps.push({ kind: "pattern-outdated", detail: `项目 pin ${actualPin.id}@${actualPin.version} 落后最新 ${actualPin.id}@${latestVer}`, actual: `${actualPin.id}@${actualPin.version}`, target: `${actualPin.id}@${latestVer}` });
      }
    }
  }

  const modules = [];
  for (const module of Array.isArray(effectiveDoc.modules) ? effectiveDoc.modules : []) {
    if (!isObject(module) || !nonEmptyString(module.id)) continue;
    const entry = evaluateProjectModule({ projectRoot, domain, module, patternDoc: effectiveDoc, patternId: effectivePin.id });
    modules.push(entry);
    if (entry.fileStatus === "missing") gaps.push({ kind: "module-missing", moduleId: entry.moduleId, detail: `缺少模块文件 ${entry.file}` });
    if (entry.fileStatus === "stale") gaps.push({ kind: "module-stale", moduleId: entry.moduleId, detail: `受管文件陈旧 ${entry.file}` });
    if (entry.fileStatus === "blocked") gaps.push({ kind: "module-blocked", moduleId: entry.moduleId, detail: entry.reason || `受管文件被拒 ${entry.file}` });
    if (entry.implementation.state !== "implemented") gaps.push({ kind: "module-pending", moduleId: entry.moduleId, detail: `模块尚未登记有效实现证据（${entry.file.replace(/[^/]+$/, "implementation.json")}）` });
  }

  const contractRel = toPosix(path.join("domains", domain, "pattern-modules", effectivePin.id, "contract.mjs"));
  const contractAbs = path.join(projectRoot, contractRel);
  let contract = { file: contractRel, status: "missing" };
  if (fs.existsSync(contractAbs)) {
    const text = fs.readFileSync(contractAbs, "utf8");
    const desired = moduleContractText({ domain, pattern: effectiveDoc });
    const guard = checkManagedWrite({ existingText: text, patternId: effectivePin.id, version: effectiveDoc.version, moduleId: CONTRACT_MODULE_ID });
    if (!guard.allowed) contract = { file: contractRel, status: "blocked", reason: guard.reason };
    else if (text !== desired) contract = { file: contractRel, status: "stale" };
    else contract = { file: contractRel, status: "current" };
  }
  if (contract.status === "missing") gaps.push({ kind: "contract-missing", detail: `缺少受管契约 ${contractRel}` });
  if (contract.status === "stale") gaps.push({ kind: "contract-stale", detail: `受管契约陈旧 ${contractRel}` });
  if (contract.status === "blocked") gaps.push({ kind: "contract-blocked", detail: contract.reason || `受管契约被拒 ${contractRel}` });

  const requiredBindings = Array.isArray(effectiveDoc.platform_bindings?.required)
    ? effectiveDoc.platform_bindings.required.map((b) => (isObject(b) ? b.capability : b)).filter(nonEmptyString)
    : [];
  const bound = new Set();
  for (const m of modules) {
    if (m.implementation.state !== "implemented") continue;
    for (const b of m.implementation.doc?.platform_bindings || []) {
      if (isObject(b) && nonEmptyString(b.capability) && Array.isArray(b.evidence) && b.evidence.length > 0) bound.add(b.capability);
    }
  }
  const missingPlatformBindings = requiredBindings.filter((c) => !bound.has(c));
  for (const capability of missingPlatformBindings) {
    gaps.push({ kind: "platform-binding-missing", capability, detail: `平台能力 ${capability} 尚无已实现模块的绑定证据` });
  }

  const verification = (Array.isArray(effectiveDoc.verification) ? effectiveDoc.verification : []).map((gate) => {
    if (gate?.check?.kind === "platform-bindings") {
      const pass = missingPlatformBindings.length === 0 && modules.some((m) => m.implementation.state === "implemented");
      return {
        id: gate.id || null,
        gate: gate.gate || "",
        status: pass ? "pass" : "gap",
        ...(pass ? {} : { detail: missingPlatformBindings.length ? `缺平台绑定：${missingPlatformBindings.join(", ")}` : "尚无已实现模块证据" }),
      };
    }
    return { id: gate?.id || null, gate: gate?.gate || "", status: "pending", detail: "需项目级验收证据/人工或 Tide 验证" };
  });
  const verificationPending = verification.filter((g) => g.status === "pending");
  for (const g of verificationPending) {
    gaps.push({ kind: "verification-pending", gateId: g.id, detail: `${g.gate}（${g.detail}）` });
  }

  const counts = {
    modulesTotal: modules.length,
    modulesPresent: modules.filter((m) => m.fileStatus === "present" || (m.kind === "generated" && m.fileStatus === "stale")).length,
    modulesMissing: modules.filter((m) => m.fileStatus === "missing").length,
    modulesStale: modules.filter((m) => m.fileStatus === "stale" || m.fileStatus === "blocked").length,
    modulesImplemented: modules.filter((m) => m.implementation.state === "implemented").length,
    modulesPending: modules.filter((m) => m.implementation.state !== "implemented").length,
    platformBindingsMissing: missingPlatformBindings.length,
    verificationPending: verificationPending.length,
  };
  const adoption = !manifest.exists ? "unadopted" : gaps.some((g) => g.kind === "pattern-outdated") ? "outdated" : "adopted";
  return {
    schema,
    ok: gaps.length === 0,
    project: projectRoot,
    domain,
    adoption,
    manifest: { exists: manifest.exists, file: toPosix(path.join(projectRoot, ADOPTION_FILE)), pin: actualPin ? `${actualPin.id}@${actualPin.version}` : null },
    pattern: { id: effectivePin.id, version: effectivePin.version, latest: latest.get(effectivePin.id) || effectivePin.version, target: `${targetPin.id}@${targetPin.version}` },
    facts: probeProjectFacts(projectRoot),
    modules,
    contract,
    platformBindings: { required: requiredBindings, missing: missingPlatformBindings },
    verification,
    counts,
    gaps,
  };
}

/** Apply/bootstraps the pattern pin + managed contract/module scaffolds into an existing project. */
export function applyProjectPattern({ root = process.cwd(), project, domain, patternPin = null, write = false, upgrade = false, date } = {}) {
  const schema = DOMAIN_PATTERN_PROJECT_APPLY_SCHEMA;
  if (!nonEmptyString(project)) return { schema, ok: false, error: "缺少 --project <dir>" };
  if (!nonEmptyString(domain) || !ID_RE.test(domain)) return { schema, ok: false, error: "缺少合法 --domain <id>" };
  const projectRoot = path.resolve(project);
  if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) return { schema, ok: false, error: `项目目录不存在：${projectRoot}` };
  const resolved = resolveTarget({ root, domain, patternPin });
  if (resolved.error) return { schema, ok: false, error: resolved.error };
  const { docs, pin: targetPin } = resolved;
  const manifest = readAdoptionManifest(projectRoot);
  if (manifest.error) return { schema, ok: false, error: manifest.error };
  const day = date || todayIsoDate();

  let effectivePin = targetPin;
  let manifestAction = "none";
  let manifestDoc = null;
  if (!manifest.exists) {
    effectivePin = targetPin;
    manifestAction = "create-manifest";
    manifestDoc = {
      schema: DOMAIN_PATTERN_ADOPTION_SCHEMA,
      domain,
      pattern: `${targetPin.id}@${targetPin.version}`,
      source: "docs/domain-patterns",
      updated: day,
    };
  } else {
    const actual = manifest.pin;
    if (actual.id === targetPin.id && actual.version === targetPin.version) {
      effectivePin = actual;
      manifestDoc = manifest.doc;
      manifestAction = "none";
    } else if (upgrade) {
      effectivePin = targetPin;
      manifestAction = "upgrade-manifest";
      manifestDoc = { ...manifest.doc, pattern: `${targetPin.id}@${targetPin.version}`, updated: day };
      if (Array.isArray(manifest.doc.history)) manifestDoc.history = [...manifest.doc.history];
      else manifestDoc.history = [];
      manifestDoc.history.unshift({
        date: day,
        from: `${actual.id}@${actual.version}`,
        to: `${targetPin.id}@${targetPin.version}`,
        note: "domain-pattern rollout --upgrade",
      });
    } else {
      // Do not silently migrate an existing project pin without --upgrade.
      effectivePin = actual;
      manifestDoc = manifest.doc;
      manifestAction = "outdated";
    }
  }
  const patternDoc = findPatternDoc(docs, effectivePin.id, effectivePin.version);
  if (!patternDoc) return { schema, ok: false, error: `找不到范式 ${effectivePin.id}@${effectivePin.version}` };

  const actions = [];
  const written = [];
  const blocked = [];
  if (manifestAction === "create-manifest" || manifestAction === "upgrade-manifest") {
    actions.push({ kind: manifestAction, file: ADOPTION_FILE, from: manifest.exists ? `${manifest.pin.id}@${manifest.pin.version}` : null, to: `${effectivePin.id}@${effectivePin.version}` });
    if (write) {
      fs.writeFileSync(path.join(projectRoot, ADOPTION_FILE), renderAdoptionManifest(manifestDoc), "utf8");
      written.push({ kind: manifestAction, file: ADOPTION_FILE });
    }
  }

  for (const module of Array.isArray(patternDoc.modules) ? patternDoc.modules : []) {
    if (!isObject(module) || !nonEmptyString(module.id)) continue;
    const dir = projectModuleDir(projectRoot, domain, effectivePin.id, module.id);
    const relDir = toPosix(path.relative(projectRoot, dir));
    if (module.kind === "generated") {
      const fileRel = toPosix(path.join(relDir, "manifest.mjs"));
      const abs = path.join(projectRoot, fileRel);
      const desired = moduleManifestText({ domain, pattern: patternDoc, module });
      const existing = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : null;
      const guard = checkManagedWrite({ existingText: existing, patternId: effectivePin.id, version: effectivePin.version, moduleId: module.id });
      if (!guard.allowed) {
        blocked.push({ moduleId: module.id, file: fileRel, reason: guard.reason });
        continue;
      }
      if (existing === desired) continue;
      const action = existing === null ? "create-generated" : "rewrite-generated";
      actions.push({ moduleId: module.id, action, file: fileRel });
      if (write) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, desired, "utf8");
        written.push({ moduleId: module.id, action, file: fileRel });
      }
    } else {
      const fileRel = toPosix(path.join(relDir, "README.md"));
      const abs = path.join(projectRoot, fileRel);
      if (fs.existsSync(abs)) continue;
      const action = module.kind === "editable" ? "create-editable" : "create-scaffold";
      actions.push({ moduleId: module.id, action, file: fileRel });
      if (write) {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, moduleSkeletonReadme({ domain, pattern: patternDoc, module }), { flag: "wx" });
        written.push({ moduleId: module.id, action, file: fileRel });
      }
    }
  }

  const contractRel = toPosix(path.join("domains", domain, "pattern-modules", effectivePin.id, "contract.mjs"));
  const contractAbs = path.join(projectRoot, contractRel);
  const existingContract = fs.existsSync(contractAbs) ? fs.readFileSync(contractAbs, "utf8") : null;
  const desiredContract = moduleContractText({ domain, pattern: patternDoc });
  const contractGuard = checkManagedWrite({ existingText: existingContract, patternId: effectivePin.id, version: effectivePin.version, moduleId: CONTRACT_MODULE_ID });
  if (!contractGuard.allowed) {
    blocked.push({ moduleId: CONTRACT_MODULE_ID, file: contractRel, reason: contractGuard.reason });
  } else if (existingContract !== desiredContract) {
    const action = existingContract === null ? "create-contract" : "rewrite-contract";
    actions.push({ moduleId: CONTRACT_MODULE_ID, action, file: contractRel });
    if (write) {
      fs.mkdirSync(path.dirname(contractAbs), { recursive: true });
      fs.writeFileSync(contractAbs, desiredContract, "utf8");
      written.push({ moduleId: CONTRACT_MODULE_ID, action, file: contractRel });
    }
  }

  return {
    schema,
    ok: blocked.length === 0,
    dryRun: !write,
    project: projectRoot,
    domain,
    pattern: { id: effectivePin.id, version: effectivePin.version },
    manifest: { action: manifestAction, file: ADOPTION_FILE, wouldWrite: manifestAction === "create-manifest" || manifestAction === "upgrade-manifest" },
    actions,
    written,
    blocked,
  };
}

/** Load docs/domain-patterns/project-portfolio.yaml (or an explicit path). */
export function loadProjectPortfolio({ root = process.cwd(), portfolioFile = null } = {}) {
  const schema = DOMAIN_PATTERN_PROJECT_PORTFOLIO_SCHEMA;
  const file = portfolioFile ? path.resolve(root, portfolioFile) : path.join(root, "docs/domain-patterns/project-portfolio.yaml");
  if (!fs.existsSync(file)) return { schema, ok: false, error: `portfolio 文件不存在：${file}`, file, projects: [] };
  let doc;
  try {
    doc = yaml.load(fs.readFileSync(file, "utf8"));
  } catch (error) {
    return { schema, ok: false, error: `portfolio YAML 无法解析：${error.message}`, file, projects: [] };
  }
  if (!isObject(doc) || doc.schema !== schema || !Array.isArray(doc.projects)) {
    return { schema, ok: false, error: `portfolio 必须是 ${schema} 且含 projects 数组`, file, projects: [] };
  }
  const seen = new Set();
  const projects = [];
  const errors = [];
  doc.projects.forEach((p, i) => {
    if (!isObject(p) || !nonEmptyString(p.id) || !ID_RE.test(p.id)) {
      errors.push(`projects[${i}].id 不合法`);
      return;
    }
    if (seen.has(p.id)) {
      errors.push(`projects[${i}].id 重复：${p.id}`);
      return;
    }
    seen.add(p.id);
    if (!nonEmptyString(p.domain) || !ID_RE.test(p.domain)) {
      errors.push(`projects[${i}].domain 不合法`);
      return;
    }
    if (!nonEmptyString(p.repo) && !nonEmptyString(p.path)) {
      errors.push(`projects[${i}] 需要 repo 或 path`);
      return;
    }
    if (p.pattern && !parsePatternPin(p.pattern)) {
      errors.push(`projects[${i}].pattern 不合法`);
      return;
    }
    projects.push({ id: p.id, domain: p.domain, repo: p.repo || null, path: p.path || null, pattern: p.pattern || null });
  });
  if (errors.length > 0) return { schema, ok: false, error: errors.join("; "), file, projects: [] };
  return { schema, ok: true, file, doc, projects };
}

/** Resolve a portfolio entry to an absolute project directory. */
export function resolvePortfolioProjectPath({ root = process.cwd(), projectsRoot = null, project }) {
  if (project.path) return path.resolve(root, project.path);
  const base = projectsRoot ? path.resolve(projectsRoot) : path.dirname(path.resolve(root));
  return path.resolve(base, project.repo);
}

/**
 * Roll out a pattern across a related-project portfolio (dry-run by default).
 */
export function rolloutDomainPatterns({ root = process.cwd(), portfolioFile = null, projectsRoot = null, write = false, upgrade = false, date } = {}) {
  const schema = DOMAIN_PATTERN_PROJECT_ROLLOUT_SCHEMA;
  const loaded = loadProjectPortfolio({ root, portfolioFile });
  if (!loaded.ok) return { schema, ok: false, error: loaded.error, projects: [], summary: {} };
  const rows = [];
  for (const project of loaded.projects) {
    const projectRoot = resolvePortfolioProjectPath({ root, projectsRoot, project });
    if (!fs.existsSync(projectRoot) || !fs.statSync(projectRoot).isDirectory()) {
      rows.push({ id: project.id, domain: project.domain, project: projectRoot, ok: false, error: "PROJECT_UNREACHABLE", gaps: [], counts: {} });
      continue;
    }
    const audit = auditProjectPattern({ root, project: projectRoot, domain: project.domain, patternPin: project.pattern });
    if (audit.error) {
      rows.push({ id: project.id, domain: project.domain, project: projectRoot, ok: false, error: audit.error, gaps: [], counts: {} });
      continue;
    }
    let apply = null;
    if (write || upgrade) {
      apply = applyProjectPattern({ root, project: projectRoot, domain: project.domain, patternPin: project.pattern, write, upgrade, date });
    }
    const post = write ? auditProjectPattern({ root, project: projectRoot, domain: project.domain, patternPin: project.pattern }) : audit;
    rows.push({
      id: project.id,
      domain: project.domain,
      project: projectRoot,
      ok: Boolean(apply ? apply.ok : audit.ok),
      adoption: post.adoption || audit.adoption,
      pattern: post.pattern || audit.pattern,
      counts: post.counts || audit.counts,
      gaps: post.gaps || audit.gaps,
      ...(apply ? { apply } : {}),
      ...(post.error ? { error: post.error } : {}),
    });
  }
  const reachable = rows.filter((r) => !r.error);
  const summary = {
    total: rows.length,
    reachable: reachable.length,
    unreachable: rows.length - reachable.length,
    adopted: rows.filter((r) => r.adoption === "adopted").length,
    outdated: rows.filter((r) => r.adoption === "outdated").length,
    unadopted: rows.filter((r) => r.adoption === "unadopted").length,
    modulesMissing: reachable.reduce((a, r) => a + (r.counts?.modulesMissing || 0), 0),
    modulesPending: reachable.reduce((a, r) => a + (r.counts?.modulesPending || 0), 0),
    modulesImplemented: reachable.reduce((a, r) => a + (r.counts?.modulesImplemented || 0), 0),
    platformBindingsMissing: reachable.reduce((a, r) => a + (r.counts?.platformBindingsMissing || 0), 0),
    verificationPending: reachable.reduce((a, r) => a + (r.counts?.verificationPending || 0), 0),
    written: rows.reduce((a, r) => a + (r.apply?.written?.length || 0), 0),
    blocked: rows.reduce((a, r) => a + (r.apply?.blocked?.length || 0), 0),
    missingProjects: rows.filter((r) => r.error === "PROJECT_UNREACHABLE").map((r) => r.id),
  };
  return { schema, ok: summary.unreachable === 0 && summary.blocked === 0 && rows.every((r) => r.ok === true), dryRun: !write, portfolio: loaded.file, projects: rows, summary };
}

/** Render a compact Markdown report for a roll-out result. */
export function renderRolloutReportMarkdown(result) {
  const lines = [
    "# 领域范式跨项目推广报告（Domain Pattern Rollout）",
    "",
    `- 生成时间：${new Date().toISOString()}`,
    `- portfolio：\`${result.portfolio || "docs/domain-patterns/project-portfolio.yaml"}\``,
    `- 模式：${result.dryRun ? "dry-run（未写入）" : "write（已写入受管文件）"}`,
    "",
    "## 汇总",
    "",
    "| 指标 | 数值 |",
    "| --- | ---: |",
    `| 项目总数 | ${result.summary.total} |`,
    `| 可访问 | ${result.summary.reachable} |`,
    `| 不可访问 | ${result.summary.unreachable} |`,
    `| 已接入（adopted） | ${result.summary.adopted} |`,
    `| 未接入（unadopted） | ${result.summary.unadopted} |`,
    `| 版本落后（outdated） | ${result.summary.outdated} |`,
    `| 缺失模块文件 | ${result.summary.modulesMissing} |`,
    `| 待实现/待补证据模块 | ${result.summary.modulesPending} |`,
    `| 已登记实现模块 | ${result.summary.modulesImplemented} |`,
    `| 缺平台绑定 | ${result.summary.platformBindingsMissing} |`,
    `| 待验证门 | ${result.summary.verificationPending} |`,
    `| 本次写入文件 | ${result.summary.written} |`,
    "",
    "## 按项目",
    "",
    "| 项目 | 领域 | 范式 | 接入状态 | 模块已实现/总数 | 缺模块 | 缺平台绑定 | 待验证门 | 缺口数 | 错误 |",
    "| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |",
  ];
  for (const r of result.projects) {
    const c = r.counts || {};
    const pattern = r.pattern ? `${r.pattern.id}@${r.pattern.version}` : "—";
    lines.push(
      `| \`${r.id}\` | \`${r.domain}\` | \`${pattern}\` | ${r.adoption || "—"} | ${c.modulesImplemented ?? 0}/${c.modulesTotal ?? 0} | ${c.modulesMissing ?? 0} | ${c.platformBindingsMissing ?? 0} | ${c.verificationPending ?? 0} | ${(r.gaps || []).length} | ${r.error || ""} |`,
    );
  }
  const problematic = result.projects.filter((r) => (r.gaps || []).length > 0 || r.error);
  if (problematic.length > 0) {
    lines.push("", "## 缺口明细", "");
    for (const r of problematic) {
      lines.push(`### \`${r.id}\`（${r.domain}）`, "");
      if (r.error) lines.push(`- 错误：${r.error}`);
      for (const g of r.gaps || []) lines.push(`- [${g.kind}] ${g.detail || ""}`);
      lines.push("");
    }
  }
  return lines.join("\n");
}
