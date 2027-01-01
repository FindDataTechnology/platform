#!/usr/bin/env node
// Domain pattern module evidence patrol.
//
//   node scripts/check-domain-pattern-modules.mjs [--run] [--json] [--repo <dir>] [--timeout <ms>]
//
// Validates every domains/<domain>/pattern-modules/<pattern>/<module>/implementation.json:
//   - status=implemented with non-empty evidence
//   - path: entries must exist in this repo; external:/story: entries are shape-checked only
//   - --run also executes each module's `checks` commands (deduplicated), catching drift
//     where code/tests regressed while the evidence file still says implemented.
import path from "node:path";
import { auditDomainPatternModuleEvidence } from "../lib/domain-pattern.js";

const args = process.argv.slice(2);
const json = args.includes("--json");
const run = args.includes("--run");
const repoIdx = args.indexOf("--repo");
const root = repoIdx >= 0 ? path.resolve(args[repoIdx + 1] || ".") : process.cwd();
const timeoutIdx = args.indexOf("--timeout");
const timeoutMs = timeoutIdx >= 0 ? Number(args[timeoutIdx + 1]) || 120000 : 120000;

const report = auditDomainPatternModuleEvidence({ root, runChecks: run, timeoutMs });
if (json) {
  console.log(JSON.stringify(report, null, 2));
} else {
  const c = report.counts;
  console.log(
    `domain-pattern 模块证据巡检：total=${c.total} implemented=${c.implemented} pending=${c.pending} stale=${c.stale} invalid=${c.invalid} missing=${c.missing}` +
      (run ? ` · checks=${c.checksPassed}/${c.checksTotal} 通过` : "（仅校验证据文件；加 --run 复跑 checks）"),
  );
  for (const item of report.items) {
    if (!item.ok) {
      const detail = item.invalidEvidence.length ? ` 失效证据=${item.invalidEvidence.join(", ")}` : "";
      console.log(`  ✗ ${item.domain}/${item.moduleId}: ${item.state}${item.reason ? `（${item.reason}）` : ""}${detail}`);
    }
  }
  if (run) {
    for (const check of report.checks.filter((c) => !c.ok)) {
      console.log(`  ✗ check 失败：${check.command} · exit=${check.exitCode ?? "timeout"} ${check.error || ""}`.trim());
      if (check.outputTail) console.log(`    ${check.outputTail.split("\n").slice(-6).join("\n    ")}`);
    }
  }
}
process.exit(report.ok ? 0 : 1);
