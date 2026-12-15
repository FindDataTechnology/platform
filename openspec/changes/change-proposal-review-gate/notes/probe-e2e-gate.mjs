// Verifier probe: REAL chain — real `tide change` CLI writes .openspec.yaml →
// real readChangeApproval reads it back → real planRound decides launch/skip.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readChangeApproval } from "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/lib/change-approval.js";
import { planRound } from "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/scripts/tide-drive.mjs";

const repo = fs.mkdtempSync(path.join(os.tmpdir(), "probe-gate-"));
fs.mkdirSync(path.join(repo, "openspec/changes/demo"), { recursive: true });
fs.writeFileSync(path.join(repo, "openspec/changes/demo/.openspec.yaml"), "schema: spec-driven\ncreated: 2026-12-16\n");
fs.writeFileSync(path.join(repo, "openspec/changes/demo/tasks.yaml"), `tasks:
  - id: "1.1"
    kind: implement
    change: demo
    files: [lib/a.js]
    acceptance: [{id: a1, kind: command-succeeds, command: "node --test lib/a.test.mjs"}]
`);
const db = path.join(repo, "probe.db");
execFileSync("sqlite3", [db, "CREATE TABLE wave_events (wave_id TEXT, kind TEXT, detail TEXT, at INTEGER);"]);

const Y = "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/scripts/tide.mjs";
const tide = (...a) => execFileSync("node", [Y, ...a], { cwd: repo, env: { ...process.env, HOME: repo }, encoding: "utf8" });
const decide = (label) => {
  const approval = readChangeApproval(fs.readFileSync(path.join(repo, "openspec/changes/demo/.openspec.yaml"), "utf8"));
  const { launch, skip } = planRound({ changes: [{ changeId: "demo", cards: [{ taskId: "bl-demo--1.1", status: "ready", kind: "implement" }], archived: null, approval }] });
  console.log(`${label.padEnd(18)} approval=${approval.status.padEnd(17)} by=${String(approval.by).padEnd(10)} launch=${JSON.stringify(launch.map(l=>l.mode))} skip=${JSON.stringify(skip.map(s=>s.reason))}`);
};

decide("stock (no key)");
console.log("request-changes →", tide("change", "request-changes", "demo", "--by", "probe", "--note", "拆卡太粗", "--db", db).trim().split("\n")[0]);
decide("after request-changes");
console.log("approve →", tide("change", "approve", "demo", "--by", "probe", "--db", db).trim().split("\n")[0]);
decide("after approve");
console.log("audit rows:", execFileSync("sqlite3", [db, "select count(*) from wave_events where kind='change.approval';"], { encoding: "utf8" }).trim());
console.log("final yaml:\n" + fs.readFileSync(path.join(repo, "openspec/changes/demo/.openspec.yaml"), "utf8"));
