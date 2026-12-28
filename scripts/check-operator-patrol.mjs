#!/usr/bin/env node
// Shape/contract checker for the operator patrol change (tide-operator-patrol).
//   node scripts/check-operator-patrol.mjs --checklist-only   # checklist only
//   node scripts/check-operator-patrol.mjs                    # checklist + launcher wiring
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CHANGE = "tide-operator-patrol";
const CHANGES = path.join(ROOT, "openspec", "changes");
const ACTIVE_CHECKLIST = path.join(CHANGES, CHANGE, "notes", "patrol-checklist.md");
const LAUNCHER = path.join(ROOT, "scripts", "tide-launch.sh");

// The change was archived (2026-12-26) while this checker still pinned only the
// active path, so the acceptance command turned red the moment it moved.
// Resolve active first, then the newest archive/<date>-<change>/ copy. If
// neither exists the "missing checklist must be red" negative case still holds.
function resolveChecklist() {
  if (existsSync(ACTIVE_CHECKLIST)) return ACTIVE_CHECKLIST;
  const archive = path.join(CHANGES, "archive");
  if (!existsSync(archive)) return null;
  const dirs = readdirSync(archive, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (d.name === CHANGE || d.name.endsWith(`-${CHANGE}`)))
    .map((d) => d.name)
    .sort()
    .reverse();
  for (const d of dirs) {
    const candidate = path.join(archive, d, "notes", "patrol-checklist.md");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

const problems = [];
const need = (src, re, label) => { if (!re.test(src)) problems.push(`missing: ${label}`); };

const CHECKLIST = resolveChecklist();
if (!CHECKLIST) {
  console.error(`check-operator-patrol: 缺少巡检清单 ${path.relative(ROOT, ACTIVE_CHECKLIST)}（active 与 archive 均无；未写 checklist 必须红）`);
  process.exit(1);
}
const text = readFileSync(CHECKLIST, "utf8");
for (const [id, name] of [["P1", "节点"], ["P2", "公网残留 5xx"], ["P3", "主检出同步"], ["P4", "提案池未点火"], ["P5", "外部探针心跳"]]) {
  need(text, new RegExp(`^##\\s+${id}\\s+${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "m"), `section ${id} ${name}`);
}
need(text, /判据命令/, "可复制判据命令");
need(text, /```bash/, "bash 代码块判据命令");
need(text, />\s*15\s*分钟/, "P2 阈值 >15 分钟");
need(text, /behind\s*>\s*0/, "P3 阈值 behind >0");
need(text, /0\s*行/, "P4 阈值 task_ledger 0 行");
need(text, /mtime\s*>\s*30\s*分钟/, "P4 阈值 mtime >30 分钟");
need(text, />\s*10\s*分钟/, "P5 阈值 >10 分钟");
need(text, /全绿/, "全绿轮只写一行规则");
need(text, /2026-12-20/, "2026-12-20 回放基线");
for (const k of ["auth", "auth-admin", "im", "paas-admin", "demo", "desk", "lawbench", "502", "503", "behind 37", "ff-only", "21 次", "4 个 change", "探针心跳过期"]) {
  if (!text.includes(k)) problems.push(`missing replay baseline token: ${k}`);
}
need(text, /权限内/, "权限内处置分界");
need(text, /权限外/, "权限外升级分界");
need(text, /escalated/, "escalated 槽位");
for (const k of ["incidents_seen", "actions_taken", "evidence_paths", "escalated"]) {
  if (!text.includes(k)) problems.push(`missing report_status slot: ${k}`);
}
if (text.includes("视情况而定")) problems.push("forbidden vague wording: 视情况而定");

if (!process.argv.includes("--checklist-only")) {
  if (!existsSync(LAUNCHER)) problems.push("missing scripts/tide-launch.sh");
  else {
    const sh = readFileSync(LAUNCHER, "utf8");
    const patrolLine = sh.split("\n").find((l) => /maint_run\s+operatorpatrol\b/.test(l)) ?? "";
    if (!patrolLine) problems.push("launcher missing maint_run operatorpatrol");
    if (!sh.includes("tide-operator-patrol")) problems.push("launcher missing tide-operator-patrol");
    if (!sh.includes("--role operator")) problems.push("launcher missing --role operator");
    // tasks.yaml 1.2 names the exact wake-up shape: hourly (3600s) throttle and
    // a forced redo of the 1.1 card. Pin both on the operatorpatrol line itself
    // so an unrelated token elsewhere in the launcher cannot satisfy them.
    if (patrolLine && !/--force-redo\s+bl-tide-operator-patrol--1\.1\b/.test(patrolLine)) {
      problems.push("launcher operatorpatrol line missing --force-redo bl-tide-operator-patrol--1.1");
    }
    if (patrolLine && !/\b3600\b/.test(patrolLine)) problems.push("launcher operatorpatrol line missing 3600s throttle");
    try { execFileSync("bash", ["-n", LAUNCHER], { stdio: "pipe" }); } catch (e) { problems.push(`tide-launch.sh bash -n failed: ${e.stderr || e.message}`); }
  }
}

if (problems.length) {
  console.error("check-operator-patrol: FAIL");
  for (const p of problems) console.error(`  · ${p}`);
  process.exit(1);
}
console.log(`check-operator-patrol: OK (${process.argv.includes("--checklist-only") ? "checklist-only" : "checklist+launcher"})`);
