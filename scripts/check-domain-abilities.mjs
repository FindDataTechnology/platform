#!/usr/bin/env node
// Gate / inspection tool for the domain solution ability layer.
//
// Structural checks run against the checked-in domains.json files. With
// `--live` it also queries FACET's `/api/solutions/:id/abilities` read model,
// which validates every ability's skills/toolkits against the latest published
// manifests of the domain's bound packs (catching catalog<->pack drift).
//
// Usage:
//   node scripts/check-domain-abilities.mjs
//   node scripts/check-domain-abilities.mjs --live
//   node scripts/check-domain-abilities.mjs --live https://facet.finddatatech.cloud

import fs from "node:fs";
import path from "node:path";
import { validateAbilityI18n, ABILITY_OVERLAY_LOCALES } from "../lib/ability-i18n.js";

const args = process.argv.slice(2);
const liveIdx = args.indexOf("--live");
const liveBase = liveIdx >= 0
  ? (args[liveIdx + 1] && !args[liveIdx + 1].startsWith("--") ? args[liveIdx + 1] : "https://facet.finddatatech.cloud")
  : null;

const files = ["web/public/domains.json", "facet/web/public/domains.json"];
const failures = [];
const summaries = [];

for (const rel of files) {
  const file = path.resolve(process.cwd(), rel);
  if (!fs.existsSync(file)) continue;
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    failures.push(`${rel}: invalid JSON (${err.message})`);
    continue;
  }
  // Canonical model: global abilityCatalog + domainBindings at top level.
  let abilitiesByDomain = new Map();
  if (Array.isArray(payload?.abilityCatalog) || Array.isArray(payload?.domainBindings)) {
    if (!Array.isArray(payload.abilityCatalog)) failures.push(`${rel}: abilityCatalog must be an array`);
    if (!Array.isArray(payload.domainBindings)) failures.push(`${rel}: domainBindings must be an array`);
    const catalog = Array.isArray(payload.abilityCatalog) ? payload.abilityCatalog : [];
    const bindings = Array.isArray(payload.domainBindings) ? payload.domainBindings : [];
    const checkLocaleCoverage = (rel, entryName, i18n, fields) => {
      for (const locale of ABILITY_OVERLAY_LOCALES) {
        const block = i18n?.[locale];
        for (const field of fields) {
          if (typeof block?.[field] !== "string" || !block[field].trim()) {
            failures.push(`${rel} ${entryName}: i18n.${locale}.${field} is required`);
          }
        }
      }
    };
    for (const [i, line] of (Array.isArray(payload?.lines) ? payload.lines : []).entries()) {
      const name = `lines[${i}] ${line?.id ?? "(none)"}`;
      for (const err of validateAbilityI18n(line?.label_i18n, { fields: ["label"], label: "label_i18n" })) failures.push(`${rel} ${name}: ${err}`);
      if (line?.note_i18n !== undefined) {
        for (const err of validateAbilityI18n(line?.note_i18n, { fields: ["note"], label: "note_i18n" })) failures.push(`${rel} ${name}: ${err}`);
      }
      checkLocaleCoverage(rel, name, line?.label_i18n, ["label"]);
    }
    for (const [i, domain] of (Array.isArray(payload?.domains) ? payload.domains : []).entries()) {
      const name = `domains[${i}] ${domain?.id ?? "(none)"}`;
      for (const err of validateAbilityI18n(domain?.label_i18n, { fields: ["label"], label: "label_i18n" })) failures.push(`${rel} ${name}: ${err}`);
      checkLocaleCoverage(rel, name, domain?.label_i18n, ["label"]);
      if (domain?.lineLabel !== undefined) {
        for (const err of validateAbilityI18n(domain?.lineLabel_i18n, { fields: ["label"], label: "lineLabel_i18n" })) failures.push(`${rel} ${name}: ${err}`);
        checkLocaleCoverage(rel, name, domain?.lineLabel_i18n, ["label"]);
      }
    }
    for (const a of catalog) {
      const id = String(a?.id ?? "").trim();
      for (const err of validateAbilityI18n(a?.i18n, { fields: ["label", "description"], label: "i18n" })) {
        failures.push(`${rel} abilityCatalog ${id || "(none)"}: ${err}`);
      }
      checkLocaleCoverage(rel, `abilityCatalog ${id || "(none)"}`, a?.i18n, ["label", "description"]);
      if (a?.pack_i18n !== undefined) {
        for (const err of validateAbilityI18n(a?.pack_i18n, { fields: ["label"], label: "pack_i18n" })) {
          failures.push(`${rel} abilityCatalog ${id || "(none)"}: ${err}`);
        }
        checkLocaleCoverage(rel, `abilityCatalog ${id || "(none)"} pack_i18n`, a?.pack_i18n, ["label"]);
      }
    }
    const domainIds = new Set((payload.domains ?? []).map((d) => d?.id).filter(Boolean));
    const byId = new Map();
    for (const a of catalog) {
      const id = String(a?.id ?? "").trim();
      if (!id) failures.push(`${rel} abilityCatalog: ability missing id`);
      else if (byId.has(id)) failures.push(`${rel} abilityCatalog: duplicate id ${id}`);
      else byId.set(id, a);
    }
    for (const b of bindings) {
      if (!domainIds.has(b?.domainId)) failures.push(`${rel} domainBindings: unknown domainId ${b?.domainId || "(none)"}`);
      if (!byId.has(b?.abilityId)) failures.push(`${rel} domainBindings: unknown abilityId ${b?.abilityId || "(none)"}`);
      if (b?.domainId && byId.has(b?.abilityId)) {
        if (!abilitiesByDomain.has(b.domainId)) abilitiesByDomain.set(b.domainId, []);
        abilitiesByDomain.get(b.domainId).push(byId.get(b.abilityId));
      }
    }
    summaries.push(`${rel}: canonical catalog ${byId.size} abilities, ${bindings.length} bindings`);
  }
  for (const domain of payload?.domains ?? []) {
    const domainAbilities = Array.isArray(payload?.abilityCatalog) && Array.isArray(payload?.domainBindings)
      ? (abilitiesByDomain.get(domain.id) ?? [])
      : (Array.isArray(domain?.abilities) ? domain.abilities : []);
    if (!domainAbilities.length) continue;
    const bindings = new Set((domain.backing?.packBindings ?? []).map((b) => b?.packId).filter(Boolean));
    if ((domain.backing?.legacyPackBindings ?? []).length) {
      failures.push(`${rel} ${domain.id}: legacyPackBindings must be removed`);
    }
    const seen = new Set();
    for (const [i, a] of domainAbilities.entries()) {
      const id = String(a?.id ?? "").trim();
      const label = String(a?.label ?? a?.label_en ?? "").trim();
      if (!id || !label) failures.push(`${rel} ${domain.id} abilities[${i}]: missing id or label`);
      if (id && seen.has(id)) failures.push(`${rel} ${domain.id} ability ${id}: duplicate id`);
      seen.add(id);
      if (!a?.packId || !bindings.has(a.packId)) {
        failures.push(`${rel} ${domain.id} ability ${id}: packId ${a?.packId || "(none)"} not in backing.packBindings`);
      }
      if (!Array.isArray(a?.skills) || !a.skills.length) {
        failures.push(`${rel} ${domain.id} ability ${id}: must list at least one skill`);
      }
    }
    summaries.push(`${rel} ${domain.id}: ${bindings.size} packs, ${domainAbilities.length} abilities`);
  }
}

if (liveBase) {
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), files[0]), "utf8"));
  } catch (err) {
    failures.push(`live: cannot read ${files[0]} (${err.message})`);
    payload = null;
  }
  const liveBindingsByDomain = new Map();
  if (Array.isArray(payload?.domainBindings) && Array.isArray(payload?.abilityCatalog)) {
    for (const b of payload.domainBindings) {
      if (!b?.domainId || !b?.abilityId) continue;
      if (!liveBindingsByDomain.has(b.domainId)) liveBindingsByDomain.set(b.domainId, 0);
      liveBindingsByDomain.set(b.domainId, liveBindingsByDomain.get(b.domainId) + 1);
    }
  }
  for (const domain of payload?.domains ?? []) {
    const liveCount = Array.isArray(payload?.abilityCatalog) && Array.isArray(payload?.domainBindings)
      ? (liveBindingsByDomain.get(domain.id) ?? 0)
      : (Array.isArray(domain?.abilities) ? domain.abilities.length : 0);
    if (!liveCount) continue;
    const url = `${liveBase.replace(/\/$/, "")}/api/solutions/${encodeURIComponent(domain.id)}/abilities`;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        failures.push(`live ${domain.id}: HTTP ${res.status} from ${url}`);
        continue;
      }
      const report = await res.json();
      if (!report?.ok) {
        for (const issue of report?.issues ?? []) failures.push(`live ${domain.id}: ${issue.code}: ${issue.message}`);
        if (!report?.issues?.length) failures.push(`live ${domain.id}: report.ok=false`);
      }
      summaries.push(`live ${domain.id}: ok=${report?.ok} packs_ready=${report?.summary?.packs_ready}/${report?.summary?.packs} abilities=${report?.summary?.abilities} unassigned=${report?.summary?.unassigned_skills}/${report?.summary?.unassigned_toolkits}`);
    } catch (err) {
      failures.push(`live ${domain.id}: ${err.message}`);
    }
  }
  // Cross-domain aggregate read model (the catalog the /abilities page reads).
  const catalogUrl = `${liveBase.replace(/\/$/, "")}/api/ability-catalog`;
  try {
    const res = await fetch(catalogUrl);
    if (!res.ok) {
      failures.push(`live catalog: HTTP ${res.status} from ${catalogUrl}`);
    } else {
      const catalog = await res.json();
      if (!catalog?.ok) {
        for (const d of catalog?.domains ?? []) {
          for (const issue of d?.issues ?? []) failures.push(`live catalog ${d.domainId}: ${issue.code}: ${issue.message}`);
        }
        if (!catalog?.summary?.issues) failures.push("live catalog: ok=false");
      }
      summaries.push(`live catalog: ok=${catalog?.ok} domains=${catalog?.summary?.domains} packs=${catalog?.summary?.packs_ready}/${catalog?.summary?.packs} abilities=${catalog?.summary?.abilities} unassigned=${catalog?.summary?.unassigned_skills}/${catalog?.summary?.unassigned_toolkits}`);
    }
  } catch (err) {
    failures.push(`live catalog: ${err.message}`);
  }
  // Domain backings are user-facing install/entry points: an unlisted or
  // renamed pack turns those links into anonymous 404s even though /api/packs
  // itself is healthy. Check across ALL domains, not just ability domains.
  try {
    const listed = [];
    for (let page = 1; page <= 50; page += 1) {
      const res = await fetch(`${liveBase.replace(/\/$/, "")}/api/packs?page=${page}&pageSize=100`);
      if (!res.ok) throw new Error(`HTTP ${res.status} from /api/packs page ${page}`);
      const body = await res.json();
      const packs = body?.packs ?? [];
      listed.push(...packs);
      if (listed.length >= (body?.total ?? 0) || packs.length === 0) break;
    }
    const publicNames = new Set(listed.map((p) => p?.name).filter(Boolean));
    const publicIds = new Set(listed.map((p) => p?.id).filter(Boolean));
    for (const domain of payload?.domains ?? []) {
      const backing = domain?.backing ?? {};
      if (backing.kind !== "pack") continue;
      const names = (backing.packs ?? [])
        .map((p) => (typeof p === "string" ? p : p?.displayName ?? p?.name ?? ""))
        .filter(Boolean);
      if (names.length === 0) failures.push(`live domains ${domain.id}: backing.kind=pack has no packs`);
      for (const name of names) {
        if (!publicNames.has(name)) failures.push(`live domains ${domain.id}: backing pack "${name}" is not in public /api/packs`);
      }
      for (const pb of backing.packBindings ?? []) {
        if (pb?.packId && !publicIds.has(pb.packId)) failures.push(`live domains ${domain.id}: backing packId ${pb.packId} is not in public /api/packs`);
      }
    }
    summaries.push(`live domains: backing packs checked against ${publicNames.size} public packs`);
  } catch (err) {
    failures.push(`live domains: ${err.message}`);
  }
}

for (const line of summaries) console.log(`ok  ${line}`);
for (const f of failures) console.error(`FAIL ${f}`);
if (failures.length) {
  console.error(`domain abilities gate: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log("domain abilities gate: ok");