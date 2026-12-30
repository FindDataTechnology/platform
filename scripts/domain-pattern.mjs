#!/usr/bin/env node
// Domain pattern constructor CLI (pilot; design: docs/domain-patterns/README.md).
//
// Usage:
//   node scripts/domain-pattern.mjs list   [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs validate [--json] [--strict] [--repo <dir>]
//   node scripts/domain-pattern.mjs plan   --domain <id> [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs verify --domain <id> [--json] [--strict] [--repo <dir>]
//   node scripts/domain-pattern.mjs verify --all [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs apply  --domain <id> [--write] [--upgrade] [--migrate] [--scaffold] [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs apply  --all [--write] [--upgrade] [--migrate] [--scaffold] [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs scaffold --domain <id> [--write] [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs scaffold --all [--write] [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs gaps   [--enqueue] [--dry-run] [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs diff   --domain <id> [--json] [--repo <dir>]
//   node scripts/domain-pattern.mjs diff   <id>@<from> <id>@<to> [--json] [--repo <dir>]
//
// Exit codes: 0 clean, 1 gaps / validation errors / --strict unmet, 2 usage error.

import path from "node:path";
import {
  applyAllDomainPatterns,
  applyAllModuleScaffolds,
  applyDomainPattern,
  applyModuleScaffold,
  collectDomainPatternGateGaps,
  diffDomainPatternPin,
  diffPatternVersions,
  enqueueDomainPatternGateChanges,
  loadPatternDocs,
  loadPatternMap,
  parsePatternPin,
  planDomainPattern,
  planModuleScaffold,
  validateDomainPatterns,
  verifyAllDomainPatterns,
  verifyDomainPattern,
} from "../lib/domain-pattern.js";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--strict") args.strict = true;
    else if (a === "--write") args.write = true;
    else if (a === "--upgrade") args.upgrade = true;
    else if (a === "--migrate") args.migrate = true;
    else if (a === "--scaffold") args.scaffold = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--all") args.all = true;
    else if (a === "--enqueue") args.enqueue = true;
    else if (a === "--repo") args.repo = argv[++i];
    else if (a === "--domain") args.domain = argv[++i];
    else if (a.startsWith("--")) {
      args.unknown = a;
    } else args._.push(a);
  }
  return args;
}

function printIssues(title, list) {
  if (!list || list.length === 0) return;
  console.log(`${title}:`);
  for (const e of list) {
    const where = [e.file, e.field].filter(Boolean).join(" ");
    console.log(`  - ${e.code || "ISSUE"}${where ? ` (${where})` : ""}: ${e.message || ""}`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const root = path.resolve(args.repo || process.cwd());

  if (args.unknown) {
    console.error(`未知参数：${args.unknown}`);
    process.exit(2);
  }
  if (!cmd || !["list", "validate", "plan", "verify", "apply", "diff", "scaffold", "gaps"].includes(cmd)) {
    console.error("用法：node scripts/domain-pattern.mjs <list|validate|plan|verify|apply|diff|scaffold|gaps> [--domain <id>] [--all] [--json] [--strict] [--write] [--upgrade] [--migrate] [--scaffold] [--enqueue] [--dry-run] [--repo <dir>]");
    process.exit(2);
  }

  if (cmd === "list") {
    const { docs, errors } = loadPatternDocs({ root });
    const { map } = loadPatternMap({ root });
    if (args.json) {
      console.log(JSON.stringify({ patterns: docs.map((d) => ({ file: d.file, id: d.doc?.id, version: d.doc?.version, status: d.doc?.status, name: d.doc?.name })), map, errors }, null, 2));
    } else {
      for (const d of docs) console.log(`${d.doc?.id}@${d.doc?.version} [${d.doc?.status}] ${d.doc?.name || ""}`);
      if (map) console.log(`对照表：${Object.keys(map.domains || {}).length} 个领域`);
    }
    process.exit(errors.length > 0 ? 1 : 0);
  }

  if (cmd === "validate") {
    const res = validateDomainPatterns({ root });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else {
      printIssues("校验错误", res.errors);
      printIssues("校验警告", res.warnings);
      console.log(`范式 ${res.counts.patterns} 套（${res.counts.versions} 个版本）；领域 ${res.counts.domains} 个；已 pin ${res.counts.pinned}，未 pin ${res.counts.unpinned}，版本落后 ${res.counts.behind}，豁免 ${res.counts.exempt}`);
    }
    const strictFail = args.strict && (res.unpinned.length > 0 || res.behind.length > 0);
    process.exit(!res.ok || strictFail ? 1 : 0);
  }

  if (cmd === "diff") {
    let res;
    if (args.domain) {
      res = diffDomainPatternPin({ root, domain: args.domain });
    } else {
      const [a, b] = args._.slice(1);
      const pa = parsePatternPin(a);
      const pb = parsePatternPin(b);
      if (!pa || !pb || pa.id !== pb.id) {
        console.error("diff 需要 --domain <id> 或同一范式的两个 pin：<id>@<from> <id>@<to>");
        process.exit(2);
      }
      res = diffPatternVersions({ root, patternId: pa.id, from: pa.version, to: pb.version });
    }
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else if (!res.ok) console.error(`diff 失败：${res.error}`);
    else {
      const label = res.domain ? `${res.domain}（pin ${res.pinnedPin} → 最新 ${res.latestPin}）` : `${res.patternId}@${res.from} → ${res.patternId}@${res.to}`;
      const changed = res.sections.filter((s) => s.status !== "unchanged");
      console.log(`${label}  behind=${res.behind === true}  变更字段=${res.changedFields.length}`);
      for (const s of changed) {
        const preview = s.status === "changed" ? `: ${JSON.stringify(s.before)} → ${JSON.stringify(s.after)}` : `: ${JSON.stringify(s.after ?? s.before)}`;
        console.log(`  [${s.status}] ${s.field}${preview}`);
      }
    }
    process.exit(res.ok ? 0 : 1);
  }



  if (cmd === "gaps") {
    const collected = collectDomainPatternGateGaps({ root });
    let enqueue = null;
    if (args.enqueue && collected.ok) {
      enqueue = enqueueDomainPatternGateChanges({ root, gaps: collected.gaps, dryRun: Boolean(args.dryRun) });
    }
    if (args.json) {
      console.log(JSON.stringify(enqueue ? { ...collected, enqueue } : collected, null, 2));
    } else if (!collected.ok) {
      console.error(`gaps 失败：${collected.error}`);
    } else {
      console.log(`领域范式验门缺口：${collected.domains} 个领域 / ${collected.gates} 个门`);
      for (const g of collected.gaps) {
        console.log(`  ${g.domain} (${g.pattern}): ${g.gates.map((x) => `${x.id}(${x.status})`).join(", ")}`);
      }
      if (enqueue) {
        console.log(`enqueue${args.dryRun ? "（dry-run）" : ""}: created=${enqueue.enqueued.length} existing=${enqueue.existing.length}${args.dryRun ? ` wouldCreate=${enqueue.wouldEnqueue.length}` : ""}`);
        for (const e of enqueue.enqueued) console.log(`  created: ${e.path}`);
      }
    }
    process.exit(collected.ok ? 0 : 1);
  }

  if (cmd === "scaffold") {
    if (args.all) {
      const res = applyAllModuleScaffolds({ root, write: Boolean(args.write) });
      if (args.json) console.log(JSON.stringify(res, null, 2));
      else if (res.error) console.error(`scaffold --all 失败：${res.error}`);
      else {
        console.log(`全量 scaffold${res.dryRun ? "（dry-run）" : "（已写入）"} ok=${res.ok} domains=${res.domains.length} written=${res.written} planned=${res.planned} blocked=${res.blocked}`);
        for (const d of res.domains) {
          if (d.skipped) console.log(`  skip ${d.domain}: ${d.skipped}`);
          else if (d.error) console.log(`  error ${d.domain}: ${d.error}`);
          else if ((d.written?.length || 0) + (d.planned?.length || 0) + (d.blocked?.length || 0) > 0) {
            console.log(`  ${d.domain}: written=${d.written?.length || 0} planned=${d.planned?.length || 0} blocked=${d.blocked?.length || 0}`);
          }
        }
      }
      process.exit(res.ok ? 0 : 1);
    }
    if (!args.domain) {
      console.error("scaffold 需要 --domain <id> 或 --all");
      process.exit(2);
    }
    const res = args.write ? applyModuleScaffold({ root, domain: args.domain, write: true }) : planModuleScaffold({ root, domain: args.domain });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else if (res.error) console.error(`scaffold 失败：${res.error}`);
    else if (res.skipped) console.log(`领域 ${args.domain} 已豁免：${res.skipped}`);
    else {
      console.log(`领域 ${args.domain} scaffold${args.write ? "（已写入）" : "（dry-run）"} ok=${res.ok} pattern=${res.pattern.id}@${res.pattern.version}`);
      for (const m of res.modules) console.log(`  [${m.status}] ${m.moduleId} (${m.kind}) ${m.file}${m.reason ? ` — ${m.reason}` : ""}`);
      if (res.contract) console.log(`  [${res.contract.status}] _contract (contract) ${res.contract.file}${res.contract.reason ? ` — ${res.contract.reason}` : ""}`);
      for (const w of res.written || []) console.log(`  written: ${w.action} ${w.file}`);
      for (const p of res.planned || []) console.log(`  planned: ${p.action} ${p.file}`);
      for (const b of res.blocked || []) console.log(`  blocked: ${b.moduleId} ${b.file} — ${b.reason}`);
    }
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "plan" || cmd === "verify" || cmd === "apply") {
    if (cmd === "verify" && args.all) {
      const portfolio = verifyAllDomainPatterns({ root });
      if (args.json) console.log(JSON.stringify(portfolio, null, 2));
      else if (portfolio.error) console.error(`verify --all 失败：${portfolio.error}`);
      else {
        const c = portfolio.counts;
        console.log(`全量 verify：${c.domains} 个领域  ok=${c.ok} gap=${c.gap} exempt=${c.exempt} unpinned=${c.unpinned}  gates pass=${c.gatePass} gap=${c.gateGap} pending=${c.gatePending} exempt=${c.gateExempt}  module-gap=${c.moduleGap ?? 0} missing=${c.moduleMissing ?? 0} stale=${c.moduleStale ?? 0} blocked=${c.moduleBlocked ?? 0}  modules pending=${c.modulePending ?? 0} implemented=${c.moduleImplemented ?? 0}`);
        for (const r of portfolio.rows) {
          const open = r.openGates.length ? `  open=${r.openGates.map((g) => `${g.id}(${g.status})`).join(",")}` : "";
          const mod = r.moduleMissing || r.moduleStale || r.moduleBlocked ? `  modules=${r.modulesStatus}(missing=${r.moduleMissing},stale=${r.moduleStale},blocked=${r.moduleBlocked})` : "";
          console.log(`  [${r.status}] ${r.domain}  ${r.pattern ?? "-"}  pass=${r.gatesPass}/${r.gatesPass + r.gatesGap + r.gatesPending + (r.gatesExempt || 0)}${mod}${open}`);
        }
      }
      process.exit(portfolio.ok ? 0 : 1);
    }
    if (cmd === "apply" && args.all) {
      const res = applyAllDomainPatterns({ root, write: Boolean(args.write), upgrade: Boolean(args.upgrade), migrate: Boolean(args.migrate), scaffold: Boolean(args.scaffold) });
      if (args.json) console.log(JSON.stringify(res, null, 2));
      else if (res.error) console.error(`apply --all 失败：${res.error}`);
      else {
        console.log(`全量 apply${res.write ? "（已写入）" : "（dry-run）"}${res.upgrade ? " [upgrade]" : ""}${res.migrate ? " [migrate]" : ""}${res.scaffold ? " [scaffold]" : ""} ok=${res.ok} domains=${res.domains.length} written=${res.written.length} planned=${res.planned.length} module-written=${res.moduleWritten} module-planned=${res.modulePlanned} module-blocked=${res.moduleBlocked}`);
        for (const d of res.domains) {
          if (d.skipped) console.log(`  skip ${d.domain}: ${d.skipped}`);
          else if (d.ok === false) console.log(`  error ${d.domain}: ${d.error}`);
          else if (d.written.length || d.planned.length || d.moduleScaffold) {
            const mw = d.moduleScaffold ? (d.moduleScaffold.written?.length || 0) + (d.moduleScaffold.planned?.length || 0) : 0;
            console.log(`  ${d.domain}: written=${d.written.length} planned=${d.planned.length}${mw ? ` modules=${d.moduleScaffold.written?.length || 0}w/${d.moduleScaffold.planned?.length || 0}p` : ""}${d.written.length ? ` → ${d.written.map((w) => `${w.file}(${w.action} ${w.pin || ""})`).join(", ")}` : ""}`);
          }
        }
      }
      process.exit(res.ok ? 0 : 1);
    }
    if (!args.domain) {
      console.error(`${cmd} 需要 --domain <id>（verify/apply 可用 --all）`);
      process.exit(2);
    }
    if (cmd === "plan") {
      const plan = planDomainPattern({ root, domain: args.domain });
      if (args.json) console.log(JSON.stringify(plan, null, 2));
      else {
        console.log(`领域 ${args.domain}  pattern=${plan.pin ?? "未声明"}`);
        for (const it of plan.items) console.log(`  [${it.status}] ${it.id}: ${it.detail}`);
        for (const a of plan.actions) console.log(`  action: ${a.action} ${a.file || ""} ${a.from ? `${a.from}→${a.to || ""}` : a.pin || ""}`);
        for (const d of plan.decisions) console.log(`  decision: ${d}`);
      }
      process.exit(plan.ok ? 0 : 1);
    }
    if (cmd === "verify") {
      const report = verifyDomainPattern({ root, domain: args.domain });
      if (args.json) console.log(JSON.stringify(report, null, 2));
      else {
        console.log(`领域 ${args.domain} 范式 ${report.pattern ? `${report.pattern.id}@${report.pattern.version}` : "?"}  verify=${report.ok ? "pass" : "gap"}`);
        for (const m of report.modules || []) console.log(`  [module:${m.status}] ${m.id}: ${m.detail}`);
        if (report.moduleFiles) {
          const mf = report.moduleFiles;
          const ct = mf.contract ? ` contract=${mf.contract.status}` : "";
          console.log(`  [module-files:${mf.status}] total=${mf.total} missing=${mf.missing} stale=${mf.stale} blocked=${mf.blocked} exempt=${mf.exempt} pending=${mf.pending ?? 0} implemented=${mf.implemented ?? 0}${ct}`);
        }
        for (const g of report.gates || []) console.log(`  [gate:${g.status}] ${g.id}: ${g.detail}`);
        if (report.stories) console.log(`  故事：total=${report.stories.total} ready=${report.stories.ready} verified=${report.stories.verified} draft=${report.stories.draft} other=${report.stories.other}`);
        for (const gap of report.openGaps || []) console.log(`  gap(${gap.kind}): ${gap.id} — ${gap.detail}`);
      }
      process.exit(report.ok ? 0 : 1);
    }
    const res = applyDomainPattern({ root, domain: args.domain, write: Boolean(args.write), upgrade: Boolean(args.upgrade), migrate: Boolean(args.migrate), scaffold: Boolean(args.scaffold) });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else {
      console.log(`领域 ${args.domain} apply${res.write ? "（已写入）" : "（dry-run）"} ok=${res.ok}${args.upgrade ? " [upgrade]" : ""}${args.migrate ? " [migrate]" : ""}${args.scaffold ? " [scaffold]" : ""}`);
      if (res.moduleScaffold) console.log(`  modules: written=${res.moduleScaffold.written?.length || 0} planned=${res.moduleScaffold.planned?.length || 0} blocked=${res.moduleScaffold.blocked?.length || 0}`);
      for (const w of res.written) console.log(`  written: ${w.file} ← ${w.action} ${w.pin || ""}${w.version ? ` (blueprint v${w.version})` : ""}`);
      for (const p of res.planned) console.log(`  planned: ${p.action} ${p.file || ""} ${p.pin || ""}`);
      for (const d of res.decisions) console.log(`  decision: ${d}`);
    }
    process.exit(res.ok ? 0 : 1);
  }
}

main();
