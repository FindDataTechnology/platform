#!/usr/bin/env node
// Verifier evidence harness for card bl-add-human-tide-board--3.1.
// NOT feature code: it runs the shipped probe against the real ledger and then,
// in the same process, evaluates the ledger's own attention set with the same
// predicate the board uses (facet/tide-human-board.js ATTENTION_SQL), so the
// four-group counts are checked against the ledger instead of a fixture.
//
//   node openspec/changes/add-human-tide-board/notes/verify-card31-attention-sets.mjs
//
// Exit 0 = every group's task-id set is identical; 1 = drift/mismatch (printed).
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../..");
const require = createRequire(import.meta.url);
const Database = require(path.join(REPO, "node_modules/better-sqlite3"));
const dbFile = process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db");

const probe = JSON.parse(
  execFileSync(process.execPath, [path.join(REPO, "scripts/probe-human-board.mjs"), "--db", dbFile, "--json"], {
    cwd: REPO,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }),
);

const db = new Database(dbFile, { readonly: true, fileMustExist: true });
const rows = db
  .prepare(
    `SELECT task_id, kind, status FROM task_ledger
      WHERE status IN ('failed','blocked','running')
         OR (kind IN ('review','verify') AND status IN ('queued','offered','ready'))`,
  )
  .all();
db.close();

const expected = { failed: [], blocked: [], running: [], "awaiting-verdict": [] };
for (const r of rows) {
  if (r.status === "failed" || r.status === "blocked" || r.status === "running") expected[r.status].push(r.task_id);
  else expected["awaiting-verdict"].push(r.task_id);
}

const sort = (a) => [...a].sort();
const same = (a, b) => JSON.stringify(sort(a)) === JSON.stringify(sort(b));

let bad = 0;
console.log(`db=${dbFile}`);
console.log(`probe.order=${probe.attention.order.join(">")} expectedOrder=${probe.attention.expectedOrder.join(">")}`);
for (const g of ["failed", "blocked", "awaiting-verdict", "running"]) {
  const got = probe.attention.taskIds[g] ?? [];
  const want = expected[g];
  const ok = same(got, want);
  if (!ok) bad += 1;
  console.log(`${ok ? "SET-EQUAL" : "SET-DIFF "} ${g}: probe=${got.length} ledger=${want.length}`);
  if (!ok) {
    console.log(`  only-in-probe=${sort(got).filter((x) => !want.includes(x)).join(",") || "-"}`);
    console.log(`  only-in-ledger=${sort(want).filter((x) => !got.includes(x)).join(",") || "-"}`);
  }
}
console.log(`probe.exit=0 attention.ok=${probe.attention.ok} total=${probe.attention.total} sources=${probe.attention.sources.join(",")}`);
console.log(`RESULT ${bad === 0 ? "same-set" : `diff-groups=${bad}`}`);
process.exit(bad === 0 ? 0 : 1);
