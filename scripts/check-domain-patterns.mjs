#!/usr/bin/env node
// Gate for the domain-pattern layer: patterns + map + blueprint pattern pins.
//
// Usage:
//   node scripts/check-domain-patterns.mjs [--json] [--repo <dir>]
//   node scripts/check-domain-patterns.mjs --strict [--json] [--repo <dir>]
//
// Exit codes: 0 clean (warnings allowed unless --strict), 1 violations or
// --strict with unpinned / outdated (behind) domains.

import path from "node:path";
import { collectDomainPatternModuleCoverage, validateDomainPatterns } from "../lib/domain-pattern.js";

const argv = process.argv.slice(2);
let repo = process.cwd();
let asJson = false;
let strict = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--json") asJson = true;
  else if (a === "--strict") strict = true;
  else if (a === "--repo") repo = argv[++i];
  else {
    console.error(`未知参数：${a}`);
    process.exit(2);
  }
}
if (!repo) {
  console.error("--repo 需要一个目录");
  process.exit(2);
}
const root = path.resolve(repo);
const res = validateDomainPatterns({ root });
const moduleCoverage = collectDomainPatternModuleCoverage({ root });
const strictFail = strict && (res.unpinned.length > 0 || res.behind.length > 0 || !moduleCoverage.ok);

if (asJson) {
  console.log(JSON.stringify({ ...res, patterns: undefined, root, strict, strictFail, moduleCoverage }, null, 2));
} else {
  for (const e of res.errors) console.log(`ERROR ${e.code}${e.file ? ` (${e.file})` : ""}: ${e.message}`);
  for (const w of res.warnings) console.log(`WARN  ${w.code}${w.file ? ` (${w.file})` : ""}: ${w.message}`);
  console.log(`patterns=${res.counts.patterns} versions=${res.counts.versions} capabilities=${res.counts.capabilities ?? 0} capability-implementations=${res.counts.capabilityImplementations ?? 0} domains=${res.counts.domains} pinned=${res.counts.pinned} unpinned=${res.counts.unpinned} behind=${res.counts.behind} exempt=${res.counts.exempt} module-gap=${moduleCoverage.counts.gap ?? 0} module-missing=${moduleCoverage.counts.missing ?? 0} module-stale=${moduleCoverage.counts.stale ?? 0} module-blocked=${moduleCoverage.counts.moduleBlocked ?? 0} module-pending=${moduleCoverage.counts.pending ?? 0} module-implemented=${moduleCoverage.counts.implemented ?? 0} contract-gap=${moduleCoverage.counts.contractGap ?? 0} contract-missing=${moduleCoverage.counts.contractMissing ?? 0} contract-stale=${moduleCoverage.counts.contractStale ?? 0}`);
  if (moduleCoverage.ok === false) {
    for (const r of moduleCoverage.rows) {
      if (r.status === "gap" || r.status === "blocked" || r.status === "unpinned") {
        console.log(`MODULE ${r.status.toUpperCase()} ${r.domain}: missing=${r.missing} stale=${r.stale} blocked=${r.blocked} contract=${r.contract?.rawStatus ?? "none"}${r.blockedDetails?.length ? ` (${r.blockedDetails.map((b) => b.reason).join("; ")})` : ""}`);
      }
    }
  }
  if (strictFail) {
    const parts = [];
    if (res.unpinned.length > 0) parts.push(`${res.unpinned.length} 个领域尚未在蓝图声明 pattern`);
    if (res.behind.length > 0) parts.push(`${res.behind.length} 个领域 pin 落后最新范式版本（${res.behind.join(", ")}）`);
    if (!moduleCoverage.ok) parts.push(`模块文件未齐：gap=${moduleCoverage.counts.gap ?? 0} 领域（missing=${moduleCoverage.counts.missing ?? 0} stale=${moduleCoverage.counts.stale ?? 0} blocked=${moduleCoverage.counts.moduleBlocked ?? 0} contract-gap=${moduleCoverage.counts.contractGap ?? 0}）；先跑 node scripts/domain-pattern.mjs apply --all --write --scaffold`);
    console.log(`STRICT: ${parts.join("；")}`);
  }
}

process.exit(!res.ok || strictFail ? 1 : 0);
