#!/usr/bin/env node
// Ability Portfolio 审计：把「领域方案里的 capability 声明」「domains.json 的 ability 声明」
// 「线上 /api/abilities 发布态」放到一张表上，暴露还没有 ability 的细分领域与构造模式。
// 只读、确定性；默认不联网，传 --online [base] 时额外读公开的 /api/abilities。
//
// Usage:
//   node scripts/ability-portfolio-audit.mjs
//   node scripts/ability-portfolio-audit.mjs --json
//   node scripts/ability-portfolio-audit.mjs --online https://facet.finddatatech.cloud
//   node scripts/ability-portfolio-audit.mjs --write   # 同步 web/public 与 facet/web/public 静态快照
import fs from "node:fs";
import path from "node:path";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const args = process.argv.slice(2);
const asJson = args.includes("--json");
const writeSnapshot = args.includes("--write");
const onlineIdx = args.indexOf("--online");
const onlineBase = onlineIdx >= 0
  ? (args[onlineIdx + 1] && !args[onlineIdx + 1].startsWith("--") ? args[onlineIdx + 1].replace(/\/$/, "") : "https://facet.finddatatech.cloud")
  : null;

const domainsPath = path.join(repoRoot, "web/public/domains.json");
const payload = JSON.parse(fs.readFileSync(domainsPath, "utf8"));
const canonicalAbilityById = new Map(
  (Array.isArray(payload.abilityCatalog) ? payload.abilityCatalog : [])
    .filter((a) => a && typeof a.id === "string")
    .map((a) => [a.id, a]),
);
const canonicalBindingsByDomain = new Map();
if (Array.isArray(payload.domainBindings)) {
  for (const b of payload.domainBindings) {
    const domainId = String(b?.domainId ?? "");
    const ability = canonicalAbilityById.get(String(b?.abilityId ?? ""));
    if (!domainId || !ability) continue;
    if (!canonicalBindingsByDomain.has(domainId)) canonicalBindingsByDomain.set(domainId, []);
    canonicalBindingsByDomain.get(domainId).push(ability);
  }
}
function abilitiesOfDomain(domain) {
  if (Array.isArray(payload.abilityCatalog) && Array.isArray(payload.domainBindings)) {
    return canonicalBindingsByDomain.get(domain.id) ?? [];
  }
  return Array.isArray(domain.abilities) ? domain.abilities : [];
}
let onlineIds = null;
if (onlineBase) {
  try {
    const res = await fetch(`${onlineBase}/api/abilities?limit=200`);
    if (res.ok) {
      const body = await res.json();
      onlineIds = new Set((body.abilities ?? []).map((a) => String(a?.id ?? "")).filter(Boolean));
    }
  } catch {
    onlineIds = null;
  }
}

function readSolution(domainId) {
  const file = path.join(repoRoot, "objects/instances", `${domainId}-solution`, "instance.json");
  if (!fs.existsSync(file)) return null;
  try {
    const inst = JSON.parse(fs.readFileSync(file, "utf8"));
    const caps = Array.isArray(inst?.blocks?.capabilities) ? inst.blocks.capabilities : [];
    return {
      pack: inst?.pack ?? null,
      status: inst?.status ?? null,
      capabilities: caps.map((c) => ({
        id: String(c?.id ?? ""),
        status: String(c?.status ?? "declared"),
        summary: String(c?.summary ?? ""),
        skills: Array.isArray(c?.skills) ? c.skills.map(String) : [],
      })),
    };
  } catch {
    return null;
  }
}

const rows = [];
for (const domain of payload.domains ?? []) {
  const abilities = abilitiesOfDomain(domain);
  const solution = readSolution(domain.id);
  const caps = solution?.capabilities ?? [];
  const capDeclared = caps.filter((c) => c.status === "declared").length;
  const capPlanned = caps.filter((c) => c.status === "planned").length;
  const capWithSkills = caps.filter((c) => c.skills.length > 0).length;
  const mcp = domain?.dossier?.included?.mcp ?? [];
  const declaredIds = abilities.map((a) => String(a?.id ?? "")).filter(Boolean);
  const skills = new Set(abilities.flatMap((a) => (Array.isArray(a.skills) ? a.skills : [])));
  const toolkits = new Set(abilities.flatMap((a) => (Array.isArray(a.toolkits) ? a.toolkits : [])));
  const onlineForDomain = onlineIds ? declaredIds.filter((id) => onlineIds.has(id)) : null;
  const missingOnline = onlineIds ? declaredIds.filter((id) => !onlineIds.has(id)) : [];
  let state;
  if (abilities.length > 0) {
    state = !onlineIds ? "declared" : missingOnline.length === 0 ? "live" : onlineForDomain.length === 0 ? "unpublished" : "partial";
  } else if (caps.length > 0) {
    state = "capability-only";
  } else {
    state = "blank";
  }
  let mode;
  if (state === "blank") mode = "blank";
  else if (capWithSkills > 0 || skills.size > 0) mode = "skill-first";
  else if (mcp.length > 0) mode = "mcp-assisted";
  else mode = "workflow-entry";
  rows.push({
    domain: domain.id,
    label: domain.label ?? domain.id,
    line: domain.line ?? "",
    state,
    mode,
    abilitiesDeclared: abilities.length,
    abilitiesOnline: onlineForDomain ? onlineForDomain.length : null,
    missingOnline,
    skillsDeclared: skills.size,
    toolkitsDeclared: toolkits.size,
    solutionStatus: solution?.status ?? null,
    solutionPack: solution?.pack ?? null,
    capabilities: caps.length,
    capabilitiesDeclared: capDeclared,
    capabilitiesPlanned: capPlanned,
    capabilitiesWithSkills: capWithSkills,
    capabilityIds: caps.map((c) => `${c.id}:${c.status}`),
    backingKind: domain?.backing?.kind ?? "none",
    // Legacy pack backings only fill backing.packs; structured bindings fill packBindings.
    // Count whichever exists so a real pack backing never audits as "pack/0".
    packBindings: Array.isArray(domain?.backing?.packBindings)
      ? domain.backing.packBindings.length
      : Array.isArray(domain?.backing?.packs)
        ? domain.backing.packs.length
        : 0,
  });
}

const summary = {
  domains: rows.length,
  domainsLive: rows.filter((r) => r.state === "live").length,
  domainsCapabilityOnly: rows.filter((r) => r.state === "capability-only").length,
  domainsBlank: rows.filter((r) => r.state === "blank").length,
  abilitiesDeclared: rows.reduce((n, r) => n + r.abilitiesDeclared, 0),
  abilitiesOnline: rows.reduce((n, r) => n + (r.abilitiesOnline ?? 0), 0),
  solutionCapabilities: rows.reduce((n, r) => n + r.capabilities, 0),
  solutionCapabilitiesDeclared: rows.reduce((n, r) => n + r.capabilitiesDeclared, 0),
  solutionCapabilitiesPlanned: rows.reduce((n, r) => n + r.capabilitiesPlanned, 0),
  solutionCapabilitiesWithSkills: rows.reduce((n, r) => n + r.capabilitiesWithSkills, 0),
  onlineChecked: Boolean(onlineIds),
  onlineBase,
};

if (writeSnapshot) {
  const snapshot = {
    schema: "ability-portfolio/1",
    summary: { ...summary, onlineChecked: false, onlineBase: null },
    domains: rows.map((r) => ({ ...r, abilitiesOnline: null, missingOnline: [] })),
  };
  for (const rel of ["web/public/ability-portfolio.json", "facet/web/public/ability-portfolio.json"]) {
    fs.writeFileSync(path.join(repoRoot, rel), `${JSON.stringify(snapshot, null, 2)}\n`);
  }
  console.log(`wrote ability-portfolio snapshot to web/public/ability-portfolio.json and facet/web/public/ability-portfolio.json`);
  if (!asJson) process.exit(0);
}

if (asJson) {
  console.log(JSON.stringify({ schema: "ability-portfolio-audit/1", generatedAt: new Date().toISOString(), summary, domains: rows }, null, 2));
  process.exit(0);
}

console.log(`Ability portfolio audit — ${summary.domains} domains · ${summary.domainsLive} live · ${summary.domainsCapabilityOnly} capability-only · ${summary.domainsBlank} blank`);
console.log(`abilities declared=${summary.abilitiesDeclared} online=${summary.onlineChecked ? summary.abilitiesOnline : "?"} · solution capabilities=${summary.solutionCapabilities} (declared ${summary.solutionCapabilitiesDeclared} / planned ${summary.solutionCapabilitiesPlanned}, with skills ${summary.solutionCapabilitiesWithSkills})`);
console.log("");
console.log("domain              state           mode             abilities(decl/online)  caps(decl/planned/skills)  backing");
for (const r of rows) {
  const a = `${r.abilitiesDeclared}/${r.abilitiesOnline ?? "?"}`;
  const c = `${r.capabilities}(${r.capabilitiesDeclared}/${r.capabilitiesPlanned}/${r.capabilitiesWithSkills})`;
  console.log(`${r.domain.padEnd(19)} ${r.state.padEnd(15)} ${r.mode.padEnd(16)} ${a.padEnd(23)} ${c.padEnd(26)} ${r.backingKind}/${r.packBindings}`);
}
const gaps = rows.filter((r) => r.state !== "live");
if (gaps.length) {
  console.log("\nGaps:");
  for (const r of gaps) {
    const reason = r.abilitiesDeclared === 0
      ? `${r.capabilities} solution capabilities (${r.capabilitiesDeclared} declared) but 0 abilities declared`
      : `declared ${r.abilitiesDeclared}, missing online: ${r.missingOnline.join(", ") || "unknown"}`;
    console.log(`- ${r.domain}: ${reason}`);
  }
}