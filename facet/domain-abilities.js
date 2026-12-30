// Ability-layer projection + integrity report for a domain solution.
//
// Model (ability-catalog/v1, schema_version 2):
//   · Ability      — global, reusable capability object (top-level abilityCatalog[]).
//   · DomainBinding— many-to-many relation binding a capability domain to an
//                    ability (top-level domainBindings[]). It is a binding, not
//                    an inline copy owned by the domain.
//   · Pack         — delivery/install shell; packs carry skills/toolkits/
//                    dashboards/MCP servers that abilities compose as sources.
//
// For backward compatibility a payload without top-level abilityCatalog /
// domainBindings is still accepted: abilities are read from domain.abilities[]
// (legacy authoring shape). Hydration always produces domain.abilities[] from
// the canonical top-level catalog + bindings when present.

import { normalizeToolkits } from "../lib/pack-toolkit-spec.js";
import { normalizeDashboardDeclarations } from "../lib/pack-dashboard-spec.js";
import { normalizeAbilityFieldI18n } from "../lib/ability-i18n.js";
import { abilityInterfaceOf } from "../packages/facet-kernel/src/ability.js";

function normalizeAbilityI18n(raw) {
  const normalized = normalizeAbilityFieldI18n(raw?.i18n, { fields: ["label", "description"] }) ?? {};
  const en = { ...(normalized.en ?? {}) };
  if (!en.label && typeof raw?.label_en === "string" && raw.label_en.trim()) en.label = raw.label_en;
  if (!en.description && typeof raw?.description_en === "string" && raw.description_en.trim()) en.description = raw.description_en;
  if (Object.keys(en).length) normalized.en = en;
  return Object.keys(normalized).length ? normalized : null;
}

function normalizeLabelI18n(raw, legacyEn) {
  const normalized = normalizeAbilityFieldI18n(raw, { fields: ["label"] }) ?? {};
  const en = normalized.en ?? {};
  if (!en.label && typeof legacyEn === "string" && legacyEn.trim()) normalized.en = { ...en, label: legacyEn };
  return Object.keys(normalized).length ? normalized : null;
}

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

function manifestDashboards(manifest) {
  return uniqueStrings(normalizeDashboardDeclarations(manifest).map((d) => d.id));
}

/**
 * Convert the canonical global catalog + domain bindings into the legacy
 * `domains[].abilities[]` projection used by domain detail views. When the
 * payload has no top-level catalog/bindings, domains are returned untouched.
 */
export function hydrateDomainsPayload(payload) {
  const data = payload && typeof payload === "object" ? payload : {};
  const domains = Array.isArray(data.domains) ? data.domains : [];
  const catalog = Array.isArray(data.abilityCatalog) ? data.abilityCatalog : null;
  const bindings = Array.isArray(data.domainBindings) ? data.domainBindings : null;
  if (!catalog || !bindings) return domains;

  const abilityById = new Map();
  for (const ability of catalog) {
    const id = String(ability?.id ?? "").trim();
    if (id && !abilityById.has(id)) abilityById.set(id, ability);
  }
  const byDomain = new Map();
  for (const binding of bindings) {
    const domainId = String(binding?.domainId ?? "").trim();
    const abilityId = String(binding?.abilityId ?? "").trim();
    if (!domainId || !abilityId) continue;
    const ability = abilityById.get(abilityId);
    if (!ability) continue;
    if (!byDomain.has(domainId)) byDomain.set(domainId, []);
    byDomain.get(domainId).push(ability);
  }
  return domains.map((domain) => ({
    ...domain,
    // Canonical binding list wins; legacy inline abilities only when no
    // binding list exists for this domain.
    abilities: byDomain.get(domain.id) ?? (Array.isArray(domain?.abilities) ? domain.abilities : []),
  }));
}

/**
 * Build the public ability-layer report for one domain.
 *
 * @param {object} domain  Domain entry (already hydrated with abilities[]).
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
      dashboards: manifestDashboards(manifest),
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
    const i18n = normalizeAbilityI18n(raw);
    const labelEn = i18n?.en?.label ?? raw?.label_en ?? null;
    const descriptionEn = i18n?.en?.description ?? raw?.description_en ?? null;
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
      label_en: labelEn,
      description: raw?.description ?? null,
      description_en: descriptionEn,
      i18n,
      packId: packId || null,
      pack: raw?.pack ?? bound?.displayName ?? pack?.name ?? null,
      pack_i18n: normalizeLabelI18n(raw?.pack_i18n, null),
      audience: raw?.audience ?? null,
      skills,
      toolkits,
      packVersion: pack?.ready ? pack.version : null,
      missingSkills,
      missingToolkits,
      // 界面出口声明（bind-ability-to-dashboard）：只在 ability 声明了才出现，
      // 未声明的旧 ability 字段与行为完全不变。
      ...(abilityInterfaceOf(raw) ?? {}),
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

function latestPackManifest(row) {
  const manifest = row?.manifest && typeof row.manifest === "object"
    ? row.manifest
    : typeof row?.manifest === "string"
      ? (() => { try { return JSON.parse(row.manifest); } catch { return {}; } })()
      : {};
  return manifest || {};
}

function extractManifestTools(manifest) {
  const tools = [];
  for (const toolkit of normalizeToolkits(manifest)) {
    const servers = Array.isArray(toolkit?.mcpServers) ? toolkit.mcpServers : [];
    for (const server of servers) {
      const allowTools = Array.isArray(server?.allowTools) ? server.allowTools : [];
      for (const tool of allowTools) {
        const name = String(tool ?? "").trim();
        if (name) tools.push({ toolkit: toolkit.id, server: String(server?.registryName ?? server?.name ?? "").trim(), tool: name });
      }
    }
  }
  return tools;
}

/**
 * Global distinct-asset inventory. Counts unique assets across the public pack
 * store and compares them with what the ability layer claims. This is the
 * "唯一资产 vs ability 引用次数" correction: summary reference sums are kept
 * separately in `refs`, never mistaken for unique asset counts.
 */
export function buildAbilityInventory({
  allPackRows = [],
  abilities = [],
  bindings = [],
  coverageDispositions = null,
  now = new Date(),
} = {}) {
  const rows = Array.isArray(allPackRows) ? allPackRows : [];
  const uniqueAbilities = new Map();
  for (const a of Array.isArray(abilities) ? abilities : []) {
    const id = String(a?.id ?? "").trim();
    if (id && !uniqueAbilities.has(id)) uniqueAbilities.set(id, a);
  }
  const abilitySkills = new Set();
  const abilityToolkits = new Set();
  for (const a of uniqueAbilities.values()) {
    for (const s of uniqueStrings(a?.skills)) abilitySkills.add(s);
    for (const t of uniqueStrings(a?.toolkits)) abilityToolkits.add(t);
  }

  const packIds = new Set();
  const skillToPacks = new Map();
  const toolkitMap = new Map();
  const mcpServers = new Set();
  const toolKeys = new Set();
  const toolNames = new Set();
  const dashboardIds = new Set();
  const dashboardPacks = new Set();
  let dashboardDecls = 0;
  let packsWithSkills = 0;
  let packsWithToolkits = 0;
  let packsWithMcp = 0;
  let packsWithDashboards = 0;
  let skillRefs = 0;
  let toolkitRefs = 0;

  for (const row of rows) {
    const packId = String(row?.packId ?? row?.pack_id ?? "").trim();
    if (!packId || packIds.has(packId)) continue;
    packIds.add(packId);
    const manifest = latestPackManifest(row);
    const skills = manifestSkills(manifest);
    const toolkits = normalizeToolkits(manifest);
    const tools = extractManifestTools(manifest);
    const dashboards = normalizeDashboardDeclarations(manifest);
    if (skills.length) packsWithSkills += 1;
    if (toolkits.length) packsWithToolkits += 1;
    if (tools.length) packsWithMcp += 1;
    if (dashboards.length) {
      packsWithDashboards += 1;
      dashboardDecls += dashboards.length;
      for (const d of dashboards) {
        const id = String(d?.id ?? "").trim();
        if (id) dashboardIds.add(id);
        dashboardPacks.add(packId);
      }
    }
    skillRefs += skills.length;
    for (const skill of skills) {
      if (!skillToPacks.has(skill)) skillToPacks.set(skill, packId);
    }
    toolkitRefs += toolkits.length;
    for (const toolkit of toolkits) {
      const id = String(toolkit?.id ?? "").trim();
      if (!id) continue;
      if (!toolkitMap.has(id)) toolkitMap.set(id, { packs: new Set(), servers: new Set() });
      toolkitMap.get(id).packs.add(packId);
      for (const server of Array.isArray(toolkit?.mcpServers) ? toolkit.mcpServers : []) {
        const name = String(server?.registryName ?? server?.name ?? "").trim();
        if (name) {
          mcpServers.add(name);
          toolkitMap.get(id).servers.add(name);
        }
      }
    }
    for (const t of tools) {
      if (t.server) mcpServers.add(t.server);
      toolKeys.add(`${t.server || t.toolkit}::${t.tool}`);
      toolNames.add(t.tool);
    }
  }

  const allSkills = [...skillToPacks.keys()];
  const allToolkits = [...toolkitMap.keys()];
  const uncoveredSkills = allSkills.filter((s) => !abilitySkills.has(s));
  const uncoveredToolkits = allToolkits.filter((t) => !abilityToolkits.has(t));
  const skillDispositions = coverageDispositions?.skills && typeof coverageDispositions.skills === "object"
    ? coverageDispositions.skills
    : {};
  const toolkitDispositions = coverageDispositions?.toolkits && typeof coverageDispositions.toolkits === "object"
    ? coverageDispositions.toolkits
    : {};
  const classifyUncovered = (names, table) => {
    const out = { non_ability: 0, excluded: 0, ability_gap: 0, unclassified: 0 };
    const unresolved = [];
    for (const name of names) {
      const status = String(table?.[name]?.status ?? "").trim();
      if (status === "non_ability" || status === "excluded" || status === "ability_gap") {
        out[status] += 1;
        if (status === "ability_gap") unresolved.push(name);
      } else {
        out.unclassified += 1;
        unresolved.push(name);
      }
    }
    return { ...out, unresolved };
  };
  const skillClass = classifyUncovered(uncoveredSkills, skillDispositions);
  const toolkitClass = classifyUncovered(uncoveredToolkits, toolkitDispositions);
  const coveredSkills = allSkills.filter((s) => abilitySkills.has(s));
  const coveredToolkits = allToolkits.filter((t) => abilityToolkits.has(t));
  const boundAbilityIds = new Set(
    (Array.isArray(bindings) ? bindings : []).map((b) => String(b?.abilityId ?? "").trim()).filter(Boolean),
  );
  const unboundAbilities = [...uniqueAbilities.keys()].filter((id) => !boundAbilityIds.has(id));

  return {
    schema: "ability-inventory/v1",
    generated_at: now.toISOString(),
    scope: "public_published_packs",
    packs: {
      total: packIds.size,
      with_skills: packsWithSkills,
      with_toolkits: packsWithToolkits,
      with_mcp: packsWithMcp,
      with_dashboards: packsWithDashboards,
    },
    skills: {
      unique: skillToPacks.size,
      refs: skillRefs,
      covered_by_abilities: coveredSkills.length,
      uncovered_by_abilities: uncoveredSkills.length,
      classified_non_ability: skillClass.non_ability,
      excluded_from_ability_scope: skillClass.excluded,
      unresolved_gaps: skillClass.ability_gap + skillClass.unclassified,
      unclassified: skillClass.unclassified,
    },
    toolkits: {
      unique: toolkitMap.size,
      refs: toolkitRefs,
      covered_by_abilities: coveredToolkits.length,
      uncovered_by_abilities: uncoveredToolkits.length,
      classified_non_ability: toolkitClass.non_ability,
      excluded_from_ability_scope: toolkitClass.excluded,
      unresolved_gaps: toolkitClass.ability_gap + toolkitClass.unclassified,
      unclassified: toolkitClass.unclassified,
    },
    coverage_dispositions: {
      schema: coverageDispositions?.schema ?? null,
      generated_at: coverageDispositions?.generatedAt ?? null,
      unresolved_gaps: {
        skills: skillClass.unresolved,
        toolkits: toolkitClass.unresolved,
      },
    },
    mcp: {
      servers_unique: mcpServers.size,
      tools_unique: toolNames.size,
      tool_pairs_unique: toolKeys.size,
    },
    dashboards: {
      declarations: dashboardDecls,
      unique_ids: dashboardIds.size,
      packs_with_dashboards: dashboardPacks.size,
    },
    abilities: {
      total: uniqueAbilities.size,
      bound: boundAbilityIds.size,
      unbound: unboundAbilities.length,
      bindings: Array.isArray(bindings) ? bindings.length : 0,
      refs: {
        abilities: Array.isArray(abilities) ? abilities.length : 0,
      },
    },
  };
}

/**
 * Cross-domain ability catalog: run every domain that has abilities through
 * buildSolutionAbilities and aggregate. Counts in summary are UNIQUE asset
 * counts (global abilities, unique skills/toolkits across those abilities),
 * while `summary.refs` preserves per-domain reference sums for compatibility
 * with the legacy ability-catalog/v1 read model.
 *
 * @param {Array} domains        domain records (domains.json, hydrated or legacy)
 * @param {Map<string, Array>} packRowsByDomainId lookupDomainPacks() rows per domain id
 * @param {Date} now
 * @param {object} [options]     { abilityCatalog, domainBindings, allPackRows }
 */
export function buildAbilityCatalog(domains = [], packRowsByDomainId = new Map(), now = new Date(), options = {}) {
  const rawDomains = Array.isArray(domains) ? domains : [];
  const hasCanonical = Array.isArray(options?.abilityCatalog) || Array.isArray(options?.domainBindings);
  const effectiveDomains = hasCanonical
    ? hydrateDomainsPayload({
        domains: rawDomains,
        abilityCatalog: options.abilityCatalog,
        domainBindings: options.domainBindings,
      })
    : rawDomains;

  const entries = [];
  const bindingPairs = [];
  const seenBindings = new Set();
  for (const domain of effectiveDomains) {
    const domainId = domain?.id ?? null;
    const abilitiesForDomain = Array.isArray(domain?.abilities) ? domain.abilities : [];
    if (abilitiesForDomain.length === 0) continue;
    if (hasCanonical && Array.isArray(options?.domainBindings)) {
      for (const binding of options.domainBindings) {
        if (binding?.domainId !== domainId || !binding?.abilityId) continue;
        const key = `${domainId}::${binding.abilityId}`;
        if (seenBindings.has(key)) continue;
        seenBindings.add(key);
        bindingPairs.push({ ...binding, domainId, abilityId: binding.abilityId });
      }
    } else {
      for (const ability of abilitiesForDomain) {
        const abilityId = String(ability?.id ?? "").trim();
        if (!abilityId) continue;
        const key = `${domainId}::${abilityId}`;
        if (seenBindings.has(key)) continue;
        seenBindings.add(key);
        bindingPairs.push({ domainId, abilityId, relation: "owns" });
      }
    }
    const rows =
      packRowsByDomainId instanceof Map
        ? packRowsByDomainId.get(domain.id) ?? []
        : packRowsByDomainId?.[domain.id] ?? [];
    const report = buildSolutionAbilities(domain, rows, now);
    entries.push({
      domainId: domain.id ?? null,
      domainLabel: domain.label ?? domain.id ?? null,
      domainLabel_en: domain.label_en ?? null,
      domainLabel_i18n: normalizeLabelI18n(domain.label_i18n, domain.label_en),
      line: domain.line ?? null,
      lineLabel: domain.lineLabel ?? null,
      lineLabel_en: domain.lineLabel_en ?? null,
      lineLabel_i18n: normalizeLabelI18n(domain.lineLabel_i18n, domain.lineLabel_en),
      ...report,
    });
  }

  const sum = (key) => entries.reduce((n, e) => n + Number(e.summary?.[key] ?? 0), 0);
  const issues = entries.reduce((n, e) => n + (Array.isArray(e.issues) ? e.issues.length : 0), 0);

  const uniqueAbilities = new Map();
  const uniquePacks = new Map();
  const uniqueSkills = new Set();
  const uniqueToolkits = new Set();
  for (const entry of entries) {
    for (const ability of entry.abilities ?? []) {
      const id = String(ability?.id ?? "").trim();
      if (!id) continue;
      if (!uniqueAbilities.has(id)) {
        uniqueAbilities.set(id, { ...ability, domainIds: [] });
      }
      const target = uniqueAbilities.get(id);
      if (entry.domainId && !target.domainIds.includes(entry.domainId)) target.domainIds.push(entry.domainId);
      for (const s of ability.skills ?? []) uniqueSkills.add(s);
      for (const t of ability.toolkits ?? []) uniqueToolkits.add(t);
    }
    for (const pack of entry.packs ?? []) {
      const id = String(pack?.packId ?? "").trim();
      if (!id) continue;
      if (!uniquePacks.has(id)) uniquePacks.set(id, { ...pack });
      else if (pack?.ready && !uniquePacks.get(id).ready) uniquePacks.set(id, { ...pack });
    }
  }

  const catalogAbilities = [...uniqueAbilities.values()];
  // 「有界面声明的 ability 数」是目录的一个可度量口径（bind-ability-to-dashboard）：
  // 从 0 起算，每补一条声明 +1，不靠印象说"有多少能力可上界面"。
  const abilitiesWithInterface = catalogAbilities.filter((a) => abilityInterfaceOf(a) !== null).length;
  const inventory = Array.isArray(options?.allPackRows)
    ? buildAbilityInventory({
        allPackRows: options.allPackRows,
        abilities: Array.isArray(options?.abilityCatalog) ? options.abilityCatalog : catalogAbilities,
        bindings: bindingPairs,
        coverageDispositions: options?.coverageDispositions ?? null,
        now,
      })
    : undefined;

  const response = {
    schema: "ability-catalog/v1",
    schema_version: 2,
    generated_at: now.toISOString(),
    ok: issues === 0,
    summary: {
      domains: entries.length,
      packs: uniquePacks.size,
      packs_ready: [...uniquePacks.values()].filter((p) => p.ready).length,
      abilities: uniqueAbilities.size,
      bindings: bindingPairs.length,
      skills: uniqueSkills.size,
      toolkits: uniqueToolkits.size,
      unassigned_skills: sum("unassigned_skills"),
      unassigned_toolkits: sum("unassigned_toolkits"),
      issues,
      abilities_with_interface: abilitiesWithInterface,
      refs: {
        packs: sum("packs"),
        abilities: sum("abilities"),
        skills: sum("skills"),
        toolkits: sum("toolkits"),
      },
    },
    abilities: catalogAbilities,
    bindings: bindingPairs,
    domains: entries,
  };
  if (inventory) response.inventory = inventory;
  return response;
}