// Ability-layer projection + integrity report for a domain solution.
//
// A domain solution keeps a small number of agent packs and authors a reusable
// ability layer inline (`domain.abilities[]`). This module normalizes that
// layer and checks it against the latest published manifests of the bound
// packs, so management surfaces and gates can see drift (missing skills or
// toolkits, unbound pack ids, pack capabilities not exposed by any ability)
// without duplicating pack knowledge in the catalog.

import { normalizeToolkits } from "../lib/pack-toolkit-spec.js";

function uniqueStrings(value) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(value) ? value : []) {
    const s = String(item ?? "").trim();
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

function manifestSkills(manifest) {
  return uniqueStrings(
    (Array.isArray(manifest?.skills) ? manifest.skills : []).map((s) =>
      typeof s === "string" ? s : s?.name ?? s?.id,
    ),
  );
}

function manifestToolkits(manifest) {
  return uniqueStrings(normalizeToolkits(manifest).map((t) => t.id));
}

/**
 * Build the public ability-layer report for one domain.
 *
 * @param {object} domain  Domain entry from domains.json.
 * @param {Array<{packId:string,name?:string,version?:string,manifest?:object}>} packRows
 *   Latest published pack rows for the domain's bound packs (lookupDomainPacks).
 * @param {Date} [now]
 */
export function buildSolutionAbilities(domain, packRows = [], now = new Date()) {
  const bindings = Array.isArray(domain?.backing?.packBindings)
    ? domain.backing.packBindings.filter((b) => b && typeof b.packId === "string" && b.packId)
    : [];
  const bindingById = new Map(bindings.map((b) => [b.packId, b]));
  const liveById = new Map();
  for (const row of Array.isArray(packRows) ? packRows : []) {
    if (row?.packId) liveById.set(row.packId, row);
  }

  const packs = bindings.map((binding) => {
    const row = liveById.get(binding.packId) ?? null;
    const manifest = row?.manifest ?? {};
    return {
      packId: binding.packId,
      name: binding.displayName || row?.name || null,
      version: row?.version ?? null,
      ready: Boolean(row),
      skills: manifestSkills(manifest),
      toolkits: manifestToolkits(manifest),
    };
  });
  const packById = new Map(packs.map((p) => [p.packId, p]));

  const issues = [];
  const abilities = [];
  const seenAbilityIds = new Set();
  const claimedSkills = new Map();
  const claimedToolkits = new Map();

  const rawAbilities = Array.isArray(domain?.abilities) ? domain.abilities : [];
  rawAbilities.forEach((raw, index) => {
    const id = String(raw?.id ?? "").trim();
    const label = String(raw?.label ?? raw?.label_en ?? "").trim();
    if (!id || !label) {
      issues.push({
        code: "ability_invalid",
        index,
        message: "ability is missing an id or label",
      });
      return;
    }
    if (seenAbilityIds.has(id)) {
      issues.push({ code: "ability_duplicate", abilityId: id, message: "duplicate ability id" });
      return;
    }
    seenAbilityIds.add(id);

    const packId = String(raw?.packId ?? "").trim();
    const bound = packId ? bindingById.get(packId) : null;
    const pack = packId ? packById.get(packId) : null;
    const skills = uniqueStrings(raw?.skills);
    const toolkits = uniqueStrings(raw?.toolkits);
    const missingSkills = [];
    const missingToolkits = [];

    if (!packId || !bound) {
      issues.push({
        code: "ability_pack_unbound",
        abilityId: id,
        packId: packId || null,
        message: packId
          ? `ability ${id} points at pack ${packId} outside backing.packBindings`
          : `ability ${id} has no packId`,
      });
    } else if (!pack?.ready) {
      issues.push({
        code: "ability_pack_missing",
        abilityId: id,
        packId,
        message: `bound pack ${packId} has no published version`,
      });
    } else {
      const liveSkills = new Set(pack.skills);
      const liveToolkits = new Set(pack.toolkits);
      for (const skill of skills) {
        if (!liveSkills.has(skill)) {
          missingSkills.push(skill);
          issues.push({
            code: "ability_skill_missing",
            abilityId: id,
            packId,
            skill,
            message: `ability ${id} references skill ${skill}, not present in pack ${packId}`,
          });
        }
      }
      for (const toolkit of toolkits) {
        if (!liveToolkits.has(toolkit)) {
          missingToolkits.push(toolkit);
          issues.push({
            code: "ability_toolkit_missing",
            abilityId: id,
            packId,
            toolkit,
            message: `ability ${id} references toolkit ${toolkit}, not present in pack ${packId}`,
          });
        }
      }
      if (!claimedSkills.has(packId)) claimedSkills.set(packId, new Set());
      if (!claimedToolkits.has(packId)) claimedToolkits.set(packId, new Set());
      for (const skill of skills) claimedSkills.get(packId).add(skill);
      for (const toolkit of toolkits) claimedToolkits.get(packId).add(toolkit);
    }

    abilities.push({
      id,
      label,
      label_en: raw?.label_en ?? null,
      description: raw?.description ?? null,
      description_en: raw?.description_en ?? null,
      packId: packId || null,
      pack: raw?.pack ?? bound?.displayName ?? pack?.name ?? null,
      audience: raw?.audience ?? null,
      skills,
      toolkits,
      packVersion: pack?.ready ? pack.version : null,
      missingSkills,
      missingToolkits,
    });
  });

  const unassigned = { skills: [], toolkits: [] };
  for (const pack of packs) {
    if (!pack.ready) continue;
    const claimedS = claimedSkills.get(pack.packId) ?? new Set();
    const claimedT = claimedToolkits.get(pack.packId) ?? new Set();
    for (const skill of pack.skills) {
      if (!claimedS.has(skill)) unassigned.skills.push({ packId: pack.packId, pack: pack.name, id: skill });
    }
    for (const toolkit of pack.toolkits) {
      if (!claimedT.has(toolkit)) unassigned.toolkits.push({ packId: pack.packId, pack: pack.name, id: toolkit });
    }
  }

  return {
    schema: "solution-abilities/v1",
    domain: domain?.id ?? null,
    ok: issues.length === 0,
    generated_at: now.toISOString(),
    summary: {
      packs: packs.length,
      packs_ready: packs.filter((p) => p.ready).length,
      abilities: abilities.length,
      skills: abilities.reduce((n, a) => n + a.skills.length, 0),
      toolkits: abilities.reduce((n, a) => n + a.toolkits.length, 0),
      unassigned_skills: unassigned.skills.length,
      unassigned_toolkits: unassigned.toolkits.length,
    },
    packs,
    abilities,
    unassigned,
    issues,
  };
}

/**
 * Cross-domain ability catalog: run every domain that authors an ability layer
 * through buildSolutionAbilities and aggregate the summaries. Purely derived
 * from the domain catalog + bound pack rows; no extra storage.
 *
 * @param {Array} domains        domain records (domains.json)
 * @param {Map<string, Array>} packRowsByDomainId lookupDomainPacks() rows per domain id
 * @param {Date} now
 */
export function buildAbilityCatalog(domains = [], packRowsByDomainId = new Map(), now = new Date()) {
  const entries = [];
  for (const domain of Array.isArray(domains) ? domains : []) {
    if (!Array.isArray(domain?.abilities) || domain.abilities.length === 0) continue;
    const rows =
      packRowsByDomainId instanceof Map
        ? packRowsByDomainId.get(domain.id) ?? []
        : packRowsByDomainId?.[domain.id] ?? [];
    const report = buildSolutionAbilities(domain, rows, now);
    entries.push({
      domainId: domain.id ?? null,
      domainLabel: domain.label ?? domain.id ?? null,
      domainLabel_en: domain.label_en ?? null,
      line: domain.line ?? null,
      lineLabel: domain.lineLabel ?? null,
      lineLabel_en: domain.lineLabel_en ?? null,
      ...report,
    });
  }

  const sum = (key) => entries.reduce((n, e) => n + Number(e.summary?.[key] ?? 0), 0);
  const issues = entries.reduce((n, e) => n + (Array.isArray(e.issues) ? e.issues.length : 0), 0);
  return {
    schema: "ability-catalog/v1",
    generated_at: now.toISOString(),
    ok: issues === 0,
    summary: {
      domains: entries.length,
      packs: sum("packs"),
      packs_ready: sum("packs_ready"),
      abilities: sum("abilities"),
      skills: sum("skills"),
      toolkits: sum("toolkits"),
      unassigned_skills: sum("unassigned_skills"),
      unassigned_toolkits: sum("unassigned_toolkits"),
      issues,
    },
    domains: entries,
  };
}
