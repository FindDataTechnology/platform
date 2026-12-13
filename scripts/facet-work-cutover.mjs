// Single-cell cutover / rollback for the work route
// (change adopt-facet-work-route 4.1/4.2).
//
//   node scripts/facet-work-cutover.mjs --root .facet --jobs cron-store/jobs.json plan
//   node scripts/facet-work-cutover.mjs --root .facet --jobs cron-store/jobs.json snapshot
//   node scripts/facet-work-cutover.mjs --root .facet --jobs cron-store/jobs.json import
//   node scripts/facet-work-cutover.mjs --root .facet --jobs cron-store/jobs.json verify
//   node scripts/facet-work-cutover.mjs --root .facet --jobs <snapshot> rollback
//
// The server MUST be stopped for import/rollback (one tick source at a time).
// Rollback restores the jobs.json snapshot and moves the work store aside, so
// the old engine boots on its own snapshot and the kernel driver is not running.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { FacetWorkCell } from "../server/facet-work-cell.js";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const root = path.resolve(arg("root", path.join(process.env.HOME || ".", ".facet")));
const jobsFile = path.resolve(arg("jobs", path.join(root, "..", "cron-store", "jobs.json")));
const space = arg("space", "cell");
let action = null;
for (let i = 2; i < process.argv.length; i += 1) {
  if (process.argv[i].startsWith("--")) { i += 1; continue; }
  action = process.argv[i];
}
action = action ?? arg("action", "plan");

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

function snapshotPath() {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(root, "snapshots", `jobs-${stamp}.json`);
}

async function main() {
  if (!fs.existsSync(jobsFile)) throw new Error(`jobs file not found: ${jobsFile}`);
  if (action === "snapshot") {
    const target = arg("out", snapshotPath());
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(jobsFile, target);
    console.log(JSON.stringify({ ok: true, action, source: jobsFile, snapshot: target, bytes: fs.statSync(target).size, sha256: sha256(target) }));
    return;
  }
  if (action === "rollback") {
    const snapshot = jobsFile;
    if (!snapshot.includes("snapshots")) throw new Error("rollback expects --jobs <snapshot under snapshots/>");
    const backup = `${jobsFile}.pre-rollback-${Date.now()}`;
    fs.copyFileSync(jobsFile, backup);
    fs.copyFileSync(snapshot, jobsFile);
    const workDir = path.join(root, "work");
    let moved = null;
    if (fs.existsSync(workDir)) {
      moved = `${workDir}.rollback-${Date.now()}`;
      fs.renameSync(workDir, moved);
    }
    console.log(JSON.stringify({ ok: true, action, restored: jobsFile, from: snapshot, preRollbackBackup: backup, workStoreMovedTo: moved }));
    return;
  }

  const cell = await new FacetWorkCell({ root, space, jobsFile, holder: `cutover-${process.pid}` }).init();
  try {
    if (action === "plan") {
      const report = cell.importJobs({ apply: false });
      console.log(JSON.stringify({ ok: true, action, total: report.total, accepted: report.accepted, excluded: report.excluded, rejected: report.rejected, items: report.items.filter((i) => i.status === "rejected") }, null, 2));
      return;
    }
    if (action === "import") {
      const report = cell.importJobs({ apply: true });
      console.log(JSON.stringify({ ok: true, action, total: report.total, imported: report.imported, skipped: report.skipped, excluded: report.excluded, rejected: report.rejected, tasks: cell.list().length, bindings: Object.keys(cell.bindings.rows).length }, null, 2));
      return;
    }
    if (action === "verify") {
      const records = JSON.parse(fs.readFileSync(jobsFile, "utf8"));
      const report = cell.importJobs({ jobs: records, apply: false });
      const tasks = cell.list();
      const ids = new Set(tasks.map((t) => t.id));
      const duplicated = tasks.map((t) => t.id).filter((id, i, all) => all.indexOf(id) !== i);
      const missing = report.items.filter((i) => i.status === "accepted" && !ids.has(i.id));
      const summary = cell.summary();
      console.log(JSON.stringify({ ok: missing.length === 0 && duplicated.length === 0, action, jobs: records.length, acceptedInJobs: report.accepted, kernelTasks: tasks.length, missingAccepted: missing.length, duplicateTaskIds: duplicated.length, oneDriver: summary.driver.running === false ? "not started by cutover" : "running-in-this-process", bindings: summary.bindings }, null, 2));
      return;
    }
    throw new Error(`unknown action '${action}' (plan|snapshot|import|verify|rollback)`);
  } finally {
    cell.close();
  }
}

main().catch((err) => {
  console.error(`[facet-work-cutover] ${err?.message || err}`);
  process.exit(1);
});
