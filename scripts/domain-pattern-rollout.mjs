#!/usr/bin/env node
// Domain pattern project rollout CLI (existing related projects, cross-repo).
// Design: docs/domain-patterns/README.md §7 / docs/domain-pattern-rollout.md.
//
// Usage:
//   node scripts/domain-pattern-rollout.mjs audit   --domain <id> --project <dir> [--pattern <id@version>] [--json] [--repo <dir>]
//   node scripts/domain-pattern-rollout.mjs apply   --domain <id> --project <dir> [--pattern <id@version>] [--write] [--upgrade] [--json] [--repo <dir>]
//   node scripts/domain-pattern-rollout.mjs rollout [--portfolio <file>] [--projects-root <dir>] [--write] [--upgrade] [--out <file>] [--json] [--repo <dir>]
//
// Exit codes: 0 clean, 1 gaps / unreachable projects / blocked files, 2 usage error.

import fs from "node:fs";
import path from "node:path";
import {
  applyProjectPattern,
  auditProjectPattern,
  renderRolloutReportMarkdown,
  rolloutDomainPatterns,
} from "../lib/domain-pattern-rollout.js";

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--json") args.json = true;
    else if (a === "--strict") args.strict = true;
    else if (a === "--write") args.write = true;
    else if (a === "--upgrade") args.upgrade = true;
    else if (a === "--help" || a === "-h") args.help = true;
    else if (a === "--repo") args.repo = argv[++i];
    else if (a === "--domain") args.domain = argv[++i];
    else if (a === "--project") args.project = argv[++i];
    else if (a === "--pattern") args.pattern = argv[++i];
    else if (a === "--portfolio") args.portfolio = argv[++i];
    else if (a === "--projects-root") args.projectsRoot = argv[++i];
    else if (a === "--out") args.out = argv[++i];
    else if (a.startsWith("--")) args.unknown = a;
    else args._.push(a);
  }
  return args;
}

function printUsage() {
  console.log("用法：node scripts/domain-pattern-rollout.mjs <audit|apply|rollout> [options]");
  console.log("  audit   --domain <id> --project <dir> [--pattern <id@version>] [--json] [--repo <dir>]");
  console.log("  apply   --domain <id> --project <dir> [--pattern <id@version>] [--write] [--upgrade] [--json] [--repo <dir>]");
  console.log("  rollout [--portfolio <file>] [--projects-root <dir>] [--write] [--upgrade] [--out <file>] [--json] [--repo <dir>]");
}

function printAudit(res) {
  if (res.error) {
    console.error(`审计失败：${res.error}`);
    return;
  }
  console.log(`项目 ${res.project}  领域 ${res.domain}  范式 ${res.pattern.id}@${res.pattern.version}  [${res.adoption}]`);
  console.log(`模块：${res.counts.modulesImplemented}/${res.counts.modulesTotal} 已登记实现；缺文件 ${res.counts.modulesMissing}；待实现 ${res.counts.modulesPending}`);
  console.log(`契约：${res.contract.status}；缺平台绑定 ${res.platformBindings.missing.length}；待验证门 ${res.counts.verificationPending}`);
  if (res.gaps.length > 0) {
    console.log("缺口：");
    for (const g of res.gaps) console.log(`  - [${g.kind}] ${g.detail || ""}`);
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  const root = path.resolve(args.repo || process.cwd());
  if (args.help || !cmd) {
    printUsage();
    process.exit(args.help ? 0 : 2);
  }
  if (args.unknown) {
    console.error(`未知参数：${args.unknown}`);
    process.exit(2);
  }
  if (!["audit", "apply", "rollout"].includes(cmd)) {
    printUsage();
    process.exit(2);
  }

  if (cmd === "audit") {
    const res = auditProjectPattern({ root, project: args.project, domain: args.domain, patternPin: args.pattern });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else printAudit(res);
    process.exit(res.error ? 2 : res.ok ? 0 : 1);
  }

  if (cmd === "apply") {
    const res = applyProjectPattern({
      root,
      project: args.project,
      domain: args.domain,
      patternPin: args.pattern,
      write: Boolean(args.write),
      upgrade: Boolean(args.upgrade),
    });
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else if (res.error) console.error(`应用失败：${res.error}`);
    else {
      console.log(`${res.dryRun ? "DRY-RUN" : "APPLIED"} ${res.project}  领域 ${res.domain}  → ${res.pattern.id}@${res.pattern.version}`);
      console.log(`manifest=${res.manifest.action}  计划 ${res.actions.length}  已写 ${res.written.length}  被拒 ${res.blocked.length}`);
      for (const a of res.actions) console.log(`  - ${a.action || a.kind}: ${a.file}`);
      for (const b of res.blocked) console.log(`  ! 拒绝覆盖 ${b.file}: ${b.reason}`);
    }
    process.exit(res.error ? 2 : res.ok ? 0 : 1);
  }

  const res = rolloutDomainPatterns({
    root,
    portfolioFile: args.portfolio,
    projectsRoot: args.projectsRoot,
    write: Boolean(args.write),
    upgrade: Boolean(args.upgrade),
  });
  if (res.error) {
    if (args.json) console.log(JSON.stringify(res, null, 2));
    else console.error(`rollout 失败：${res.error}`);
    process.exit(2);
  }
  const md = renderRolloutReportMarkdown(res);
  if (args.out) {
    const outPath = path.resolve(root, args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, md, "utf8");
  }
  if (args.json) console.log(JSON.stringify(res, null, 2));
  else {
    console.log(md);
    if (args.out) console.log(`\n报告已写入：${path.resolve(root, args.out)}`);
  }
  process.exit(res.ok ? 0 : 1);
}

main();
