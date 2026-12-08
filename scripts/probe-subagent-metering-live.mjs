#!/usr/bin/env node
// probe-subagent-metering-live.mjs — 5.3 read-only fan-out reconciliation probe.
//
// Run INSIDE the platform pod (`kubectl exec -c platform`). Reads the target
// non-main-user cell DB and reports:
//   - whether subagent_usage_events exists (lazy migration);
//   - child rows: parent_session_id / parent_turn_id backlinks, real agent_id,
//     outcome, attribution_source, tokens;
//   - the parent pack_usage_events row on the same turn_id for token reconciliation.
//
// Read-only: opens every DB in readonly mode, writes nothing.
//
// Usage: node scripts/probe-subagent-metering-live.mjs [cellId]
//   default cell 3fdc7b8e8ac03b68 (platform-test customer).

import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire("/app/package.json");
const Database = require("better-sqlite3");

const CELL = process.argv[2] || "3fdc7b8e8ac03b68";
const DB = `/data/cells/${CELL}/data/data/app.db`;

function dumpDb(dbPath) {
  const db = new Database(dbPath, { readonly: true });
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
  const out = { db: dbPath, hasSubagentTable: tables.includes("subagent_usage_events") };

  if (out.hasSubagentTable) {
    out.subagentRows = db.prepare(
      `SELECT id, ts, parent_session_id, parent_turn_id, child_session_id, agent_id,
              pack_id, outcome, model, attribution_source, prompt_tokens, completion_tokens, total_tokens
         FROM subagent_usage_events ORDER BY ts ASC`,
    ).all();
    out.backlinked = out.subagentRows.filter(
      (r) => r.parent_session_id != null && r.parent_turn_id != null && r.agent_id != null && r.agent_id !== "none",
    );
  }

  if (tables.includes("pack_usage_events")) {
    out.packUsageColumns = db.prepare("PRAGMA table_info(pack_usage_events)").all().map((c) => c.name);
    out.parentRows = db.prepare("SELECT * FROM pack_usage_events ORDER BY ts DESC LIMIT 20").all();
  }
  db.close();
  return out;
}

if (!existsSync(DB)) {
  console.log(JSON.stringify({ error: "db missing", db: DB, cell: CELL }, null, 2));
  process.exit(0);
}

const report = dumpDb(DB);
console.log("REPORT_JSON=" + JSON.stringify(report, null, 2));

// Reference: any other cell carrying subagent rows, to distinguish cron /
// platform-owned children from a real fan-out (read-only survey).
const cellsRoot = "/data/cells";
if (existsSync(cellsRoot)) {
  for (const cell of readdirSync(cellsRoot)) {
    const p = join(cellsRoot, cell, "data/data/app.db");
    if (cell === CELL || !existsSync(p)) continue;
    try {
      const db = new Database(p, { readonly: true });
      const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((r) => r.name);
      if (!tables.includes("subagent_usage_events")) { db.close(); continue; }
      const n = db.prepare("SELECT COUNT(*) n FROM subagent_usage_events").get().n;
      if (n > 0) {
        const rows = db.prepare(
          `SELECT parent_session_id, parent_turn_id, child_session_id, agent_id, outcome, attribution_source, total_tokens
             FROM subagent_usage_events ORDER BY ts DESC LIMIT 5`,
        ).all();
        console.log(`\nREFERENCE cell ${cell} rows=${n}`);
        for (const r of rows) console.log(JSON.stringify(r));
      }
      db.close();
    } catch (e) {
      console.error(`survey ${cell}: ${e?.message}`);
    }
  }
}
