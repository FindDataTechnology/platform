#!/usr/bin/env node
// Pins the checklist path contract of check-operator-patrol.mjs:
//   - active change path works;
//   - after archive, archive/<date>-tide-operator-patrol/ is found instead;
//   - no checklist anywhere is still red (negative case must keep working);
//   - launcher wiring negative case stays red.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(REPO, "scripts", "check-operator-patrol.mjs");
const CHANGE = "tide-operator-patrol";

function findChecklist() {
  const active = path.join(REPO, "openspec", "changes", CHANGE, "notes", "patrol-checklist.md");
  if (existsSync(active)) return active;
  const archive = path.join(REPO, "openspec", "changes", "archive");
  for (const d of readdirSync(archive).filter((n) => n.endsWith(`-${CHANGE}`)).sort().reverse()) {
    const p = path.join(archive, d, "notes", "patrol-checklist.md");
    if (existsSync(p)) return p;
  }
  throw new Error("no patrol-checklist.md in active or archive");
}

// Public snapshots prune openspec/changes/ (including the archived real
// checklist). The sandbox tests only pin the checker's shape contract, so a
// minimal synthetic checklist with the same required sections/tokens keeps the
// contract testable without shipping internal ops notes.
const SNAPSHOT_FIXTURE = [
  "# 巡检清单 fixture",
  "## P1 节点",
  "## P2 公网残留 5xx",
  "## P3 主检出同步",
  "## P4 提案池未点火",
  "## P5 外部探针心跳",
  "判据命令",
  "```bash",
  "echo fixture",
  "```",
  ">15 分钟",
  "behind >0",
  "0 行",
  "mtime >30 分钟",
  ">10 分钟",
  "全绿",
  "2026-12-20",
  "auth auth-admin im paas-admin demo desk lawbench 502 503 behind 37 ff-only 21 次 4 个 change 探针心跳过期",
  "权限内 权限外 escalated incidents_seen actions_taken evidence_paths",
].join("\n");
let CHECKLIST;
try {
  CHECKLIST = readFileSync(findChecklist(), "utf8");
} catch {
  CHECKLIST = SNAPSHOT_FIXTURE;
}
const WIRED_LAUNCHER = [
  "#!/usr/bin/env bash",
  "maint_run operatorpatrol \"node scripts/tide-run-backlog.mjs --changes tide-operator-patrol --role operator --force-redo bl-tide-operator-patrol--1.1\" 3600",
  "",
].join("\n");

function sandbox({ checklistAt = null, launcher = WIRED_LAUNCHER } = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), "patrol-checker-"));
  mkdirSync(path.join(root, "scripts"), { recursive: true });
  writeFileSync(path.join(root, "scripts", "check-operator-patrol.mjs"), readFileSync(SCRIPT));
  if (checklistAt) {
    const dest = path.join(root, checklistAt);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, CHECKLIST);
  }
  if (launcher !== null) writeFileSync(path.join(root, "scripts", "tide-launch.sh"), launcher);
  return root;
}

function run(root, args = []) {
  return spawnSync(process.execPath, [path.join(root, "scripts", "check-operator-patrol.mjs"), ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

test("active change path passes checklist-only", () => {
  const root = sandbox({ checklistAt: `openspec/changes/${CHANGE}/notes/patrol-checklist.md` });
  try {
    const r = run(root, ["--checklist-only"]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /OK \(checklist-only\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("archived change path passes checklist-only and full check", () => {
  const root = sandbox({ checklistAt: `openspec/changes/archive/2026-12-26-${CHANGE}/notes/patrol-checklist.md` });
  try {
    for (const args of [["--checklist-only"], []]) {
      const r = run(root, args);
      assert.equal(r.status, 0, r.stderr);
      assert.match(r.stdout, /check-operator-patrol: OK/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("missing checklist is still red", () => {
  const root = sandbox();
  try {
    const r = run(root, ["--checklist-only"]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /缺少巡检清单/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("launcher missing operatorpatrol wiring is red in full mode", () => {
  const root = sandbox({
    checklistAt: `openspec/changes/archive/2026-12-26-${CHANGE}/notes/patrol-checklist.md`,
    launcher: "#!/usr/bin/env bash\ntrue\n",
  });
  try {
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /launcher missing maint_run operatorpatrol/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("launcher operatorpatrol line missing 3600s throttle or force-redo is red", () => {
  const root = sandbox({
    checklistAt: `openspec/changes/archive/2026-12-26-${CHANGE}/notes/patrol-checklist.md`,
    launcher: [
      "#!/usr/bin/env bash",
      "maint_run operatorpatrol \"node scripts/tide-run-backlog.mjs --changes tide-operator-patrol --role operator\" 60",
      "",
    ].join("\n"),
  });
  try {
    const r = run(root);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /missing --force-redo bl-tide-operator-patrol--1\.1/);
    assert.match(r.stderr, /missing 3600s throttle/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});