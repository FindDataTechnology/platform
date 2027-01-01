#!/usr/bin/env node
// Domain pattern transition CLI: plan/apply a from→to paradigm transition across
// domains with isolated per-domain packets. Design: docs/domain-pattern-transition.md
//
// Usage:
//   node scripts/domain-pattern-transition.mjs plan --pattern <id> --from <ver> --to <ver>
//        [--domain <id>] [--max-slots 18] [--json] [--repo <dir>]
//   node scripts/domain-pattern-transition.mjs apply --domain <id> --pattern <id> --from <ver> --to <ver>
//        [--write] [--note <text>] [--json] [--repo <dir>]
//   node scripts/domain-pattern-transition.mjs validate-abilities [--json] [--repo <dir>]
//
// Exit codes: 0 ok, 1 gaps / failed, 2 usage error.

import path from "node:path";
import {
  applyPatternTransitionDomain,
  buildPatternTransitionReport,
  renderTransitionReport,
} from "../lib/domain-pattern-transition.js";
import { validatePackAbilityReferences, validateAbilityComposition, loadAbilityManifests } from "../lib/ability-composition.js";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--write") args.write = true;
    else if (a === "--pattern") args.pattern = argv[++i];
    else if (a === "--from") args.from = argv[++i];
    else if (a === "--to") args.to = argv[++i];
    else if (a === "--domain") args.domain = argv[++i];
    else if (a === "--max-slots") args.maxSlots = Number(argv[++i]);
    else if (a === "--note") args.note = argv[++i];
    else if (a === "--repo") args.repo = argv[++i];
    else args._.push(a);
  }
  return args;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const root = path.resolve(args.repo || process.cwd());
  if (!cmd || !["plan", "apply", "validate-abilities"].includes(cmd)) {
    console.error("用法：plan --pattern <id> --from <ver> --to <ver> | apply --domain <id> --pattern <id> --from <ver> --to <ver> [--write] | validate-abilities");
    process.exit(2);
  }
  if (cmd === "validate-abilities") {
    const { manifests, invalid } = loadAbilityManifests(root);
    const errors = [...invalid.map((item) => ({ file: item.file, message: item.reason }))];
    for (const [id, manifest] of manifests) {
      const res = validateAbilityComposition(manifest, { root });
      for (const err of res.errors) errors.push({ file: manifest.__file || id, message: `${err.code}: ${err.message}` });
    }
    const packs = validatePackAbilityReferences(root);
    errors.push(...packs.errors.map((e) => ({ file: e.path, message: `${e.code}: ${e.message}` })));
    const out = { ok: errors.length === 0, abilities: manifests.size, packs: packs.checked, errors };
    if (args.json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`ability composition: ${out.ok ? "OK" : "FAIL"} abilities=${out.abilities} packs=${out.packs.length} errors=${errors.length}`);
      for (const e of errors) console.log(`  - ${e.file}: ${e.message}`);
    }
    process.exit(out.ok ? 0 : 1);
  }
  if (cmd === "plan") {
    const report = buildPatternTransitionReport({
      root,
      patternId: args.pattern,
      from: args.from,
      to: args.to,
      domain: args.domain || null,
      maxSlots: Number.isFinite(args.maxSlots) && args.maxSlots > 0 ? args.maxSlots : 18,
    });
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else process.stdout.write(renderTransitionReport(report));
    process.exit(report.ok ? 0 : 1);
  }
  const res = applyPatternTransitionDomain({
    root,
    domain: args.domain,
    patternId: args.pattern,
    from: args.from,
    to: args.to,
    write: Boolean(args.write),
    note: args.note || null,
  });
  if (args.json) console.log(JSON.stringify(res, null, 2));
  else if (!res.ok) console.error(`transition apply 失败：${res.error}`);
  else {
    console.log(`domain-pattern transition apply${res.write ? "（已写入）" : "（dry-run）"} ${res.domain}: ${res.from} → ${res.to}`);
    for (const line of res.actionsSummary) console.log(`  action: ${line}`);
    for (const f of res.written.length ? res.written : res.wouldWrite) console.log(`  ${res.write ? "written" : "would-write"}: ${f}`);
    for (const f of res.createdModuleEvidence) console.log(`  module-evidence: ${f}`);
  }
  process.exit(res.ok ? 0 : 1);
}

main();
