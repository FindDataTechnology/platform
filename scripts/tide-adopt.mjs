#!/usr/bin/env node
// CLI for 存量项目 Tide 化：audit / plan / bootstrap。
//
//   node scripts/tide-adopt.mjs audit [--workspace <dir>] [--json] [--out <report.md>] [--json-out <summary.json>]
//   node scripts/tide-adopt.mjs plan  [--workspace <dir>] [--json] [--out <plan.md>] [--json-out <plan.json>]
//   node scripts/tide-adopt.mjs bootstrap [--workspace <dir>] [--dry-run] [--json]

import fs from "node:fs";
import path from "node:path";
import {
  bootstrapAdoption,
  buildAdoptionAudit,
  buildAdoptionPlan,
  renderAdoptionAuditMarkdown,
  renderAdoptionPlanMarkdown,
} from "../lib/tide-adopt.js";

function parseArgs(argv) {
  const [cmd = "audit", ...rest] = argv;
  const opts = { cmd, workspace: process.cwd(), json: false, out: null, jsonOut: null, dryRun: false, help: false };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    const next = () => rest[++i];
    if (a === "--workspace" || a === "-w") opts.workspace = path.resolve(next() || ".");
    else if (a === "--json") opts.json = true;
    else if (a === "--out") opts.out = next();
    else if (a === "--json-out") opts.jsonOut = next();
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--help" || a === "-h") opts.help = true;
    else if (a === "audit" || a === "plan" || a === "bootstrap") opts.cmd = a;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

function writeOut(fileRel, content) {
  const abs = path.isAbsolute(fileRel) ? fileRel : path.resolve(process.cwd(), fileRel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`tide-adopt: ${err.message}`);
    process.exit(2);
  }
  if (opts.help || !["audit", "plan", "bootstrap"].includes(opts.cmd)) {
    console.log(
      [
        "Usage:",
        "  node scripts/tide-adopt.mjs audit [--workspace <dir>] [--json] [--out <report.md>] [--json-out <summary.json>]",
        "  node scripts/tide-adopt.mjs plan  [--workspace <dir>] [--json] [--out <plan.md>] [--json-out <plan.json>]",
        "  node scripts/tide-adopt.mjs bootstrap [--workspace <dir>] [--dry-run] [--json]",
      ].join("\n"),
    );
    process.exit(opts.help ? 0 : 2);
  }
  try {
    if (opts.cmd === "bootstrap") {
      const res = bootstrapAdoption({ workspace: opts.workspace, dryRun: opts.dryRun });
      if (opts.json) console.log(JSON.stringify(res, null, 2));
      else {
        console.log(`tide-adopt bootstrap${res.dryRun ? " (dry-run)" : ""}: workspace=${res.workspace}`);
        console.log(`  written: ${res.written.length ? res.written.join(", ") : "(none)"}`);
        console.log(`  skipped: ${res.skipped.length ? res.skipped.join(", ") : "(none)"}`);
        if (res.next?.length) {
          console.log("  next:");
          for (const t of res.next) console.log(`    [${t.priority}] ${t.title}`);
        }
      }
      return;
    }
    const audit = buildAdoptionAudit({ workspace: opts.workspace });
    if (opts.cmd === "audit") {
      const md = renderAdoptionAuditMarkdown(audit);
      if (opts.out) console.log(`report: ${writeOut(opts.out, md.endsWith("\n") ? md : md + "\n")}`);
      if (opts.jsonOut) console.log(`json: ${writeOut(opts.jsonOut, JSON.stringify(audit, null, 2) + "\n")}`);
      if (opts.json) console.log(JSON.stringify(audit, null, 2));
      else if (!opts.out) console.log(md);
      else console.log(`tide-adopt audit: level=${audit.level} score=${audit.score}% gaps=${audit.gaps.length}`);
      return;
    }
    const plan = buildAdoptionPlan(audit);
    const md = renderAdoptionPlanMarkdown(plan);
    if (opts.out) console.log(`plan: ${writeOut(opts.out, md.endsWith("\n") ? md : md + "\n")}`);
    if (opts.jsonOut) console.log(`json: ${writeOut(opts.jsonOut, JSON.stringify(plan, null, 2) + "\n")}`);
    if (opts.json) console.log(JSON.stringify(plan, null, 2));
    else if (!opts.out) console.log(md);
    else console.log(`tide-adopt plan: level=${plan.level} tasks=${plan.totalTasks}`);
  } catch (err) {
    console.error(`tide-adopt ${opts.cmd}: ${err?.message || err}`);
    process.exit(1);
  }
}

main();
