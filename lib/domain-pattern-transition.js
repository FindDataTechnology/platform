// ── Domain-pattern transition planner (范式转换过渡规划) ───────────────────
//
// Turns "范式转换 → 领域按新范式定制调整 → 多路并发修改" into a deterministic
// plan: reads a from/to pattern pair, computes the per-domain delta (new
// modules, capabilities, verification gates), emits one isolated work packet
// per domain with disjoint owned files, and marks shared files (the map) for
// serial integration. Also provides a per-domain apply helper for pilot
// rollouts (upgrade pin + scaffold + module evidence).
//
// No network, no model calls. Tests: lib/ability-composition.test.mjs.

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import {
  loadPatternDocs,
  loadPatternMap,
  parsePatternPin,
  upgradeBlueprintPatternText,
  updateMapPatternPinText,
  applyModuleScaffold,
  planModuleScaffold,
  diffPatternVersions,
} from "./domain-pattern.js";
import { loadPlatformCapabilities } from "./platform-capabilities.js";

export const DOMAIN_PATTERN_TRANSITION_SCHEMA = "domain-pattern-transition/v1";
export const DOMAIN_PATTERN_TRANSITION_APPLY_SCHEMA = "domain-pattern-transition-apply/v1";
const MAP_FILE = "docs/domain-patterns/domain-pattern-map.yaml";

function isObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function readYamlFile(file) {
  try {
    return { doc: yaml.load(fs.readFileSync(file, "utf8")), error: null };
  } catch (error) {
    return { doc: null, error: error.message };
  }
}

function capabilityNames(list) {
  return (Array.isArray(list) ? list : [])
    .map((item) => (isObject(item) ? item.capability : item))
    .filter((item) => nonEmptyString(item));
}

function moduleMap(pattern) {
  const map = new Map();
  for (const module of Array.isArray(pattern?.modules) ? pattern.modules : []) {
    if (isObject(module) && nonEmptyString(module.id)) map.set(module.id, module);
  }
  return map;
}

function gateMap(pattern) {
  const map = new Map();
  for (const gate of Array.isArray(pattern?.verification) ? pattern.verification : []) {
    if (isObject(gate) && nonEmptyString(gate.id)) map.set(gate.id, gate);
  }
  return map;
}

function deltaOf(fromDoc, toDoc) {
  const fromModules = moduleMap(fromDoc);
  const toModules = moduleMap(toDoc);
  const newModules = [];
  const changedModules = [];
  const removedModules = [];
  for (const [id, module] of toModules) {
    if (!fromModules.has(id)) newModules.push({ id, kind: module.kind, responsibility: module.responsibility || "", uses: Array.isArray(module.uses) ? module.uses : [] });
    else if (JSON.stringify(fromModules.get(id)) !== JSON.stringify(module)) changedModules.push({ id, kind: module.kind, responsibility: module.responsibility || "" });
  }
  for (const id of fromModules.keys()) if (!toModules.has(id)) removedModules.push(id);

  const fromCaps = new Set(capabilityNames(fromDoc?.platform_bindings?.required));
  const toCaps = new Set(capabilityNames(toDoc?.platform_bindings?.required));
  const newCapabilities = [...toCaps].filter((c) => !fromCaps.has(c));
  const removedCapabilities = [...fromCaps].filter((c) => !toCaps.has(c));

  const fromGates = gateMap(fromDoc);
  const toGates = gateMap(toDoc);
  const newGates = [];
  const changedGates = [];
  for (const [id, gate] of toGates) {
    if (!fromGates.has(id)) newGates.push({ id, gate: gate.gate || "" });
    else if (JSON.stringify(fromGates.get(id)) !== JSON.stringify(gate)) changedGates.push(id);
  }
  return { newModules, changedModules, removedModules, newCapabilities, removedCapabilities, newGates, changedGates };
}

function storyFocus(blueprint, domain) {
  const stories = Array.isArray(blueprint?.user_stories) ? blueprint.user_stories : [];
  const re = /(ability|能力|pack|组件|看板|toolkit|dashboard|组装|dashboard)/i;
  const hits = stories
    .filter((story) => story?.status === "ready" || story?.status === "verified")
    .filter((story) => re.test(JSON.stringify(story)))
    .map((story) => story.id);
  return hits;
}

function customizationHints(domain, delta, focusStories) {
  const hints = [];
  hints.push(`以 ${domain} 的蓝图故事为范围，为新增交付面（${delta.newModules.map((m) => m.id).join("、") || "无新模块"}）补齐领域定制实现与验收证据`);
  if (delta.newCapabilities.length > 0) {
    hints.push(`通过平台能力 ${delta.newCapabilities.join("、")} 实现，不复制平台能力代码；pack 使用 abilityId@range 语义引用`);
  }
  if (focusStories.length > 0) hints.push(`重点核对能力/组件相关故事：${focusStories.join("、")}`);
  else hints.push(`本域无明显 ability/pack 关键词故事；按领域蓝图补一条可验证的能力接入/引用场景`);
  hints.push(`共享文件 ${MAP_FILE} 的对应行由 integrator 串行更新，域内工作包不得改写共享 map`);
  return hints;
}

function verifyCommandsFor(domain, patternId) {
  return [
    `node scripts/domain-pattern.mjs verify --domain ${domain} --json`,
    `node scripts/domain-pattern.mjs module-plan --domain ${domain}`,
    "node scripts/check-domain-patterns.mjs --strict",
    "node scripts/check-platform-capabilities.mjs",
    `node scripts/domain-orchestration.mjs verify --domain ${domain} --strict`,
  ];
}

export function buildPatternTransitionReport({
  root = process.cwd(),
  patternId,
  from,
  to,
  domain = null,
  maxSlots = 18,
} = {}) {
  if (!nonEmptyString(patternId) || !nonEmptyString(from) || !nonEmptyString(to)) {
    return { schema: DOMAIN_PATTERN_TRANSITION_SCHEMA, ok: false, error: "需要 patternId、from、to" };
  }
  if (from === to) return { schema: DOMAIN_PATTERN_TRANSITION_SCHEMA, ok: false, error: "from 与 to 相同，无需过渡" };
  const { docs } = loadPatternDocs({ root });
  const findDoc = (version) => docs.find((d) => d.doc?.id === patternId && d.doc?.version === version)?.doc || null;
  const fromDoc = findDoc(from);
  const toDoc = findDoc(to);
  if (!fromDoc) return { schema: DOMAIN_PATTERN_TRANSITION_SCHEMA, ok: false, error: `找不到源范式 ${patternId}@${from}` };
  if (!toDoc) return { schema: DOMAIN_PATTERN_TRANSITION_SCHEMA, ok: false, error: `找不到目标范式 ${patternId}@${to}` };

  const delta = deltaOf(fromDoc, toDoc);
  const diff = diffPatternVersions({ root, patternId, from, to });
  const { map } = loadPatternMap({ root });
  if (!isObject(map?.domains)) return { schema: DOMAIN_PATTERN_TRANSITION_SCHEMA, ok: false, error: "无法读取 domain-pattern-map.yaml" };

  const matchingDomains = Object.entries(map.domains)
    .filter(([, row]) => parsePatternPin(row?.pattern)?.id === patternId)
    .map(([id]) => id)
    .sort();
  if (domain) {
    if (!matchingDomains.includes(domain)) {
      return { schema: DOMAIN_PATTERN_TRANSITION_SCHEMA, ok: false, error: `领域「${domain}」不适用范式 ${patternId}` };
    }
  }
  const targets = domain ? [domain] : matchingDomains;
  const targetPin = `${patternId}@${to}`;
  const fromPin = `${patternId}@${from}`;

  const sharedFiles = [MAP_FILE];
  const packets = [];
  const domains = [];
  for (const [index, id] of targets.entries()) {
    const blueprintRel = `product-blueprints/${id}.yaml`;
    const blueprintAbs = path.join(root, blueprintRel);
    const blockers = [];
    let blueprint = null;
    if (!fs.existsSync(blueprintAbs)) {
      blockers.push("BLUEPRINT_MISSING");
    } else {
      const { doc, error } = readYamlFile(blueprintAbs);
      if (error || !isObject(doc)) blockers.push("BLUEPRINT_INVALID");
      else blueprint = doc;
    }
    const mapPin = map.domains[id]?.pattern || null;
    const blueprintPin = blueprint?.pattern || null;
    if (mapPin !== fromPin) blockers.push(`MAP_PIN_NOT_FROM(${mapPin || "-"})`);
    if (blueprintPin && blueprintPin !== fromPin) blockers.push(`BLUEPRINT_PIN_NOT_FROM(${blueprintPin})`);

    const scaffold = planModuleScaffold({ root, domain: id, pin: targetPin });
    if (!scaffold?.ok) blockers.push(`SCAFFOLD_PLAN_FAILED(${scaffold?.error || "unknown"})`);
    const focusStories = storyFocus(blueprint, id);
    const customization = customizationHints(id, delta, focusStories);
    const ownedFiles = [
      blueprintRel,
      `domains/${id}/pattern-modules/${patternId}/**`,
      `verification/bindings/${id}.yaml`,
    ];
    const blockCount = blockers.length;
    const readiness = blockCount > 0 ? "blocked" : "ready";
    domains.push({
      domain: id,
      readiness,
      blockers,
      currentPin: blueprintPin || mapPin,
      targetPin,
      blueprint: blueprintRel,
      focusStories,
      customization,
      modulePlan: Array.isArray(scaffold?.planned) ? scaffold.planned.map((p) => ({ moduleId: p.moduleId, action: p.action, file: p.file })) : [],
      blockedModules: Array.isArray(scaffold?.blocked) ? scaffold.blocked : [],
      ownedFiles,
    });
    packets.push({
      packetId: `pattern-transition:${patternId}:${to}:${id}`,
      slot: index + 1,
      kind: "domain-adjustment",
      domain: id,
      title: `${id}: ${fromPin} → ${targetPin} 定制调整`,
      readiness,
      blockers,
      targetPin,
      owns: { files: ownedFiles, sharedFiles },
      changes: {
        newModules: delta.newModules,
        changedModules: delta.changedModules,
        newCapabilities: delta.newCapabilities,
        newGates: delta.newGates,
        customization,
        focusStories,
      },
      steps: [
        `在分支上把 ${blueprintRel} 的 pattern 升级到 ${targetPin}（或由 CLI apply --domain ${id} --write 完成）`,
        `运行 node scripts/domain-pattern.mjs apply --domain ${id} --upgrade --scaffold --write，物化 ${delta.newModules.map((m) => m.id).join("、") || "受影响模块"} 骨架并重写受管 contract/manifest`,
        "为新模块补真实 implementation.json（status=implemented，evidence 与 platform_bindings 指向真实文件/故事）",
        "按领域蓝图故事补齐能力组装/语义引用定制与验证绑定分片",
        `不要改 ${MAP_FILE}；该行由 integrator 串行合并`,
      ],
      acceptance: [
        `blueprint pattern === ${targetPin}`,
        `map row === ${targetPin}（integrator 落盘）`,
        "所有新模块 readiness=implemented，无 pending/blocked",
        "check-domain-patterns --strict 通过且本域无 behind/draft 警告（发布前 lift active）",
        "新增能力门 ability-composition 通过",
      ],
      verifyCommands: verifyCommandsFor(id, patternId),
    });
  }

  const slots = Math.max(1, Number.isFinite(maxSlots) ? Math.floor(maxSlots) : 18);
  const readyPackets = packets.filter((p) => p.readiness === "ready");
  const batches = [];
  for (let i = 0; i < readyPackets.length; i += slots) batches.push(readyPackets.slice(i, i + slots).map((p) => p.packetId));
  const warnings = [];
  if (toDoc.status === "draft") warnings.push({ code: "TRANSITION_TARGET_DRAFT", message: `目标范式 ${targetPin} 仍是 draft；试点域可 pin，全部领域迁完并验证后再提升为 active` });

  return {
    schema: DOMAIN_PATTERN_TRANSITION_SCHEMA,
    ok: true,
    pattern: { id: patternId, from, to, fromStatus: fromDoc.status, toStatus: toDoc.status, targetPin },
    delta: { ...delta, diffOk: Boolean(diff?.ok), diffSections: Array.isArray(diff?.sections) ? diff.sections.filter((s) => s.changed).map((s) => s.section) : [] },
    sharedFiles,
    serialPolicy: `域内文件可并行修改；${sharedFiles.join("、")} 由 integrator 串行写，避免并发写同一 map 冲突`,
    slots: { max: slots, batches },
    counts: {
      domains: targetDomainsCount(targets),
      ready: readyPackets.length,
      blocked: packets.length - readyPackets.length,
      packets: packets.length,
      batches: batches.length,
    },
    warnings,
    domains,
    packets,
    serialSteps: [
      `各域工作包并行完成域内文件与验收证据，提交各自分支/PR`,
      `integrator 逐域把 ${MAP_FILE} 对应行更新为 ${targetPin}（或由 CLI apply --domain <id> --write 串行执行）`,
      "integrator 运行跨域门禁（check-domain-patterns --strict、check-platform-capabilities、domain-orchestration verify）后在批次末尾整体发布；draft 试点验收后再把目标范式 status 提升为 active",
    ],
  };
}

function targetDomainsCount(list) {
  return new Set(list).size;
}

/** Render a compact human-readable transition plan. */
export function renderTransitionReport(report) {
  if (!report?.ok) return `domain-pattern-transition: ${report?.error || "failed"}`;
  const lines = [
    `# 范式过渡计划：${report.pattern.id} ${report.pattern.from} → ${report.pattern.to} (${report.pattern.fromStatus} → ${report.pattern.toStatus})`,
    "",
    `- 领域：${report.counts.ready} ready / ${report.counts.blocked} blocked（共 ${report.counts.domains}）`,
    `- 并发槽位：${report.slots.max}，批次数：${report.slots.batches.length}`,
    `- 新增模块：${report.delta.newModules.map((m) => m.id).join("、") || "无"}；新增能力：${report.delta.newCapabilities.join("、") || "无"}；新增门：${report.delta.newGates.map((g) => g.id).join("、") || "无"}`,
    `- 共享文件（串行）：${report.sharedFiles.join("、")}`,
  ];
  for (const warning of report.warnings || []) lines.push(`- 警告：${warning.code} ${warning.message}`);
  lines.push("", "## 域工作包");
  for (const p of report.packets) {
    lines.push(`- [${p.readiness}] ${p.domain}（slot ${p.slot}）：${p.title}`);
    if (p.blockers.length > 0) lines.push(`  - 阻塞：${p.blockers.join("; ")}`);
    lines.push(`  - 拥有文件：${p.owns.files.join("、")}`);
    for (const hint of p.changes.customization) lines.push(`  - ${hint}`);
  }
  lines.push("", "## 串行整合步骤");
  for (const step of report.serialSteps) lines.push(`- ${step}`);
  return `${lines.join("\n")}\n`;
}

/**
 * Apply a single-domain transition (pilot / serial integrator). Dry-run by default.
 * Requires the blueprint/map to currently pin `${patternId}@${from}`.
 */
export function applyPatternTransitionDomain({
  root = process.cwd(),
  domain,
  patternId,
  from,
  to,
  write = false,
  date,
  note = null,
} = {}) {
  const schema = DOMAIN_PATTERN_TRANSITION_APPLY_SCHEMA;
  if (!nonEmptyString(domain) || !nonEmptyString(patternId) || !nonEmptyString(from) || !nonEmptyString(to)) {
    return { schema, ok: false, error: "需要 domain、patternId、from、to" };
  }
  const { docs } = loadPatternDocs({ root });
  const toDoc = docs.find((d) => d.doc?.id === patternId && d.doc?.version === to)?.doc || null;
  if (!toDoc) return { schema, ok: false, error: `找不到目标范式 ${patternId}@${to}` };
  const blueprintRel = `product-blueprints/${domain}.yaml`;
  const blueprintAbs = path.join(root, blueprintRel);
  if (!fs.existsSync(blueprintAbs)) return { schema, ok: false, error: `蓝图不存在：${blueprintRel}` };
  const blueprintText = fs.readFileSync(blueprintAbs, "utf8");
  const { doc: blueprint } = readYamlFile(blueprintAbs);
  const currentPin = blueprint?.pattern || null;
  const expectedPin = `${patternId}@${from}`;
  if (currentPin !== expectedPin) {
    return { schema, ok: false, error: `域 ${domain} 当前 pin=${currentPin || "-"}，不是期望的 ${expectedPin}` };
  }
  const { map } = loadPatternMap({ root });
  const mapPin = map?.domains?.[domain]?.pattern || null;
  if (mapPin !== expectedPin) {
    return { schema, ok: false, error: `域 ${domain} 对照表 pin=${mapPin || "-"}，不是期望的 ${expectedPin}` };
  }
  const targetPin = `${patternId}@${to}`;
  const mapFile = path.join(root, MAP_FILE);
  const mapText = fs.readFileSync(mapFile, "utf8");
  const upgraded = upgradeBlueprintPatternText(blueprintText, targetPin, { date, note });
  const nextBlueprintText = upgraded.text;
  const nextMapText = updateMapPatternPinText(mapText, domain, targetPin);

  const plannedWrites = [blueprintRel, MAP_FILE];
  const createdModuleEvidence = [];
  let scaffoldResult = null;

  if (write) {
    fs.writeFileSync(blueprintAbs, nextBlueprintText, "utf8");
    fs.writeFileSync(mapFile, nextMapText, "utf8");
    scaffoldResult = applyModuleScaffold({ root, domain, write: true });
    if (!scaffoldResult?.ok) return { schema, ok: false, error: `scaffold 失败：${scaffoldResult?.error || "unknown"}`, written: plannedWrites };
    const registry = loadPlatformCapabilities({ root }).doc;
    for (const module of Array.isArray(toDoc.modules) ? toDoc.modules : []) {
      if (!isObject(module) || !nonEmptyString(module.id)) continue;
      const uses = Array.isArray(module.uses) ? module.uses.filter((c) => nonEmptyString(c)) : [];
      if (uses.length === 0) continue;
      const dir = path.join(root, "domains", domain, "pattern-modules", patternId, module.id);
      const implFile = path.join(dir, "implementation.json");
      if (fs.existsSync(implFile)) continue;
      const bindings = [];
      const evidence = [];
      let complete = true;
      for (const capability of uses) {
        const section = registry?.capabilities?.[capability];
        const implPath = section?.implementations?.[0]?.path;
        if (!nonEmptyString(implPath) || !fs.existsSync(path.join(root, implPath))) {
          complete = false;
          break;
        }
        bindings.push({ capability, evidence: [`path:${implPath}`] });
        if (!evidence.includes(`path:${implPath}`)) evidence.push(`path:${implPath}`);
      }
      if (!complete) continue;
      const payload = {
        schema: "domain-pattern-module-implementation/v1",
        status: "implemented",
        evidence: [...evidence, "path:docs/domain-patterns/ability-composition-requirement.md"],
        platform_bindings: bindings,
        notes: `由平台能力承载（${uses.join("、")}）；领域侧 pack 接入与故事证据在过渡工作包内按蓝图补齐。`,
      };
      fs.writeFileSync(implFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
      const relImpl = path.relative(root, implFile);
      plannedWrites.push(relImpl);
      createdModuleEvidence.push(relImpl);
    }
  }

  const blueprintAction = `${blueprintRel}: ${currentPin} → ${targetPin}`;
  return {
    schema,
    ok: true,
    domain,
    patternId,
    from,
    to,
    targetPin,
    write,
    actions: [
      { action: "upgrade-blueprint-pin", file: blueprintRel, from: currentPin, to: targetPin },
      { action: "update-map-pin", file: MAP_FILE, domain, from: mapPin, to: targetPin },
      { action: "scaffold-modules", file: `domains/${domain}/pattern-modules/${patternId}/**`, write },
    ],
    actionsSummary: [blueprintAction, `${MAP_FILE}: ${domain} → ${targetPin}`, `scaffold domains/${domain}/pattern-modules/${patternId}/**`],
    written: write ? [...plannedWrites, ...((scaffoldResult?.written || []).map((w) => w.file))] : [],
    wouldWrite: plannedWrites,
    createdModuleEvidence,
    scaffold: scaffoldResult ? { ok: scaffoldResult.ok, changed: scaffoldResult.written || [], modules: (scaffoldResult.modules || []).map((m) => ({ moduleId: m.moduleId, status: m.status, readiness: m.readiness, action: m.action })) } : null,
    nextVerifyCommands: verifyCommandsFor(domain, patternId),
  };
}
