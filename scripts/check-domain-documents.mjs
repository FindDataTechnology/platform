#!/usr/bin/env node
// Gate / inspection tool for the domain solution document layer.
//
// Structural checks run against Tide's checked-in domains catalogs + objects
// store: every catalog domain must have a valid capability-solution object
// whose pinned template digest matches the active solution-design mode plan.
// With `--live` it also checks the FACET `/api/object-documents` read model.
//
// Usage:
//   node scripts/check-domain-documents.mjs
//   node scripts/check-domain-documents.mjs --live
//   node scripts/check-domain-documents.mjs --live https://facet.finddatatech.cloud

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildObjectLibrary, resolveObjectsRoot } from "../facet/object-routes.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const liveIdx = args.indexOf("--live");
const liveBase = liveIdx >= 0
  ? (args[liveIdx + 1] && !args[liveIdx + 1].startsWith("--") ? args[liveIdx + 1] : "https://facet.finddatatech.cloud")
  : null;

const failures = [];

function checkSkillRuntime(rel, lib, failures) {
  const rt = lib?.skillRuntime;
  if (!rt || typeof rt !== "object") {
    failures.push(`${rel}: skillRuntime readiness summary missing (running build is outdated)`);
    return;
  }
  const total = (rt.ready || 0) + (rt.partial || 0) + (rt.missing || 0) + (rt.none || 0);
  if (rt.skills !== (lib.counts?.skillCatalogSkills || 0)) {
    failures.push(`${rel}: skillRuntime.skills=${rt.skills} != skillCatalogSkills=${lib.counts?.skillCatalogSkills || 0}`);
  }
  if (total !== rt.skills) {
    failures.push(`${rel}: skillRuntime status counts ${total} != skills ${rt.skills}`);
  }
  if (rt.requiredServers !== (lib.counts?.skillCatalogUniqueMcpServers || 0)) {
    failures.push(`${rel}: skillRuntime.requiredServers=${rt.requiredServers} != skillCatalogUniqueMcpServers=${lib.counts?.skillCatalogUniqueMcpServers || 0}`);
  }
  if ((rt.installedServers || 0) + (rt.missingServers || 0) !== (rt.requiredServers || 0)) {
    failures.push(`${rel}: skillRuntime installedServers+missingServers != requiredServers`);
  }
  if (!Array.isArray(rt.missingServerList) || rt.missingServerList.length !== (rt.missingServers || 0)) {
    failures.push(`${rel}: skillRuntime.missingServerList length != missingServers`);
  }
}

const summaries = [];
const domainsFiles = ["web/public/domains.json", "facet/web/public/domains.json"];
const { dir: objectsDir, source } = resolveObjectsRoot({ env: process.env });

for (const rel of domainsFiles) {
  const file = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(file)) continue;
  let lib;
  try {
    lib = buildObjectLibrary({ dir: objectsDir, source, env: process.env, webDist: path.dirname(file) });
  } catch (err) {
    failures.push(`${rel}: cannot build object library: ${err?.message || err}`);
    continue;
  }
  const mode = lib.modes.find((m) => m.id === "solution-design");
  if (!mode?.coverage) {
    failures.push(`${rel}: solution-design mode has no domain coverage (mode missing or invalid)`);
    continue;
  }
  for (const doc of mode.coverage.documents || []) {
    for (const item of doc.items || []) {
      if (item.status === "ok") continue;
      failures.push(`${rel} ${item.domainId}: ${doc.id}=${item.status}${item.instanceId ? ` (${item.instanceId})` : ""}`);
    }
  }
  if ((lib.counts.invalidInstances || 0) > 0) {
    for (const inst of lib.instances.filter((i) => !i.integrity?.ok)) {
      failures.push(`${rel}: invalid object instance ${inst.ref || inst.id}: ${(inst.integrity?.errors || []).map((e) => e.code).join(",") || "unknown"}`);
    }
  }
  if (!lib.skillCatalog || (lib.counts.skillCatalogSkills || 0) <= 0) {
    failures.push(`${rel}: skills-catalog.json missing or empty (skills-resolve cannot gate unknown skills)`);
  }
  if ((lib.counts.capabilitySkillBindings || 0) <= 0) {
    failures.push(`${rel}: capability-solution instances contain no resolved skill bindings`);
  }
  if ((lib.counts.skillCatalogWithMcpServers || 0) <= 0 || (lib.counts.skillCatalogUniqueMcpServers || 0) <= 0) {
    failures.push(`${rel}: skills-catalog exposes no real MCP server dependencies (run objects/skill-catalog.mjs sync)`);
  }
  if ((lib.counts.skillCatalogWithMcpTools || 0) <= 0 || (lib.counts.skillCatalogMcpToolRefs || 0) <= 0) {
    failures.push(`${rel}: skills-catalog exposes no MCP tool refs (run objects/skill-catalog.mjs sync)`);
  }
  checkSkillRuntime(rel, lib, failures);
  const s = mode.coverage.summary;
  const rt = lib.skillRuntime || {};
  const assessed = (rt.ready || 0) + (rt.partial || 0) + (rt.missing || 0);
  summaries.push(`${rel}: domains=${s.domains} required=${s.requiredDocuments} ok=${s.ok} missing=${s.missing} invalid=${s.invalid} templateMismatch=${s.templateMismatch} skills=${lib.counts.capabilitySkillBindings || 0}/${lib.counts.uniqueBoundSkills || 0} catalog=${lib.counts.skillCatalogSkills || 0} mcp=${lib.counts.skillCatalogWithMcpServers || 0}skills/${lib.counts.skillCatalogUniqueMcpServers || 0}servers/${lib.counts.skillCatalogMcpToolRefs || 0}tools runtime=${rt.ready || 0}/${assessed}ready partial=${rt.partial || 0} missing=${rt.missing || 0} packs=${rt.installedPacks || 0} installedServers=${rt.installedServers || 0} (store=${source})`);
}

if (liveBase) {
  const url = `${liveBase.replace(/\/$/, "")}/api/object-documents`;
  try {
    const res = await fetch(url);
    if (!res.ok) {
      failures.push(`live: HTTP ${res.status} from ${url}`);
    } else {
      const lib = await res.json();
      const mode = (lib?.modes || []).find((m) => m.id === "solution-design");
      if (!lib?.ok) failures.push("live: /api/object-documents ok=false");
      else if (!mode?.coverage) failures.push("live: solution-design coverage missing");
      else {
        if (!lib.skillCatalog || (lib.counts?.skillCatalogSkills || 0) <= 0) {
          failures.push("live: skills-catalog missing or empty");
        }
        if ((lib.counts?.capabilitySkillBindings || 0) <= 0) {
          failures.push("live: capability-solution instances contain no resolved skill bindings");
        }
        if ((lib.counts?.skillCatalogWithMcpServers || 0) <= 0 || (lib.counts?.skillCatalogUniqueMcpServers || 0) <= 0 || (lib.counts?.skillCatalogWithMcpTools || 0) <= 0 || (lib.counts?.skillCatalogMcpToolRefs || 0) <= 0) {
          failures.push("live: skills-catalog missing real MCP server/tool dependencies (running build is outdated)");
        }
        if ((lib.counts?.invalidInstances || 0) > 0) {
          failures.push(`live: ${lib.counts.invalidInstances} invalid object instance(s)`);
        }
        for (const doc of mode.coverage.documents || []) {
          for (const item of doc.items || []) {
            if (item.status !== "ok") failures.push(`live ${item.domainId}: ${doc.id}=${item.status}${item.instanceId ? ` (${item.instanceId})` : ""}`);
          }
        }
        checkSkillRuntime("live", lib, failures);
        const s = mode.coverage.summary;
        const rt = lib.skillRuntime || {};
        const assessed = (rt.ready || 0) + (rt.partial || 0) + (rt.missing || 0);
        summaries.push(`live: domains=${s.domains} required=${s.requiredDocuments} ok=${s.ok} missing=${s.missing} invalid=${s.invalid} templateMismatch=${s.templateMismatch} skills=${lib.counts?.capabilitySkillBindings || 0}/${lib.counts?.uniqueBoundSkills || 0} catalog=${lib.counts?.skillCatalogSkills || 0} mcp=${lib.counts?.skillCatalogWithMcpServers || 0}skills/${lib.counts?.skillCatalogUniqueMcpServers || 0}servers/${lib.counts?.skillCatalogMcpToolRefs || 0}tools runtime=${rt.ready || 0}/${assessed}ready partial=${rt.partial || 0} missing=${rt.missing || 0} packs=${rt.installedPacks || 0} installedServers=${rt.installedServers || 0}`);
      }
    }
  } catch (err) {
    failures.push(`live: ${err.message}`);
  }
}

for (const line of summaries) console.log(`ok  ${line}`);
for (const f of failures) console.error(`FAIL ${f}`);
if (failures.length) {
  console.error(`domain documents gate: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log("domain documents gate: ok");