#!/usr/bin/env node
// ── probe-human-board — run the three board read faces against a REAL ledger ──
//
//   node scripts/probe-human-board.mjs --db "$HOME/.facet/tide.db" --json
//   node scripts/probe-human-board.mjs --db <path> --change <id> --limit 20
//
// WHY (openspec: add-human-tide-board 3.1 / b7 ②): a projection proven only on a
// fixture proves nothing about 我现在该关心什么. This probe runs the SAME
// adapters the routes call against the operator's real tide.db, and prints the
// attention group order + counts NEXT TO the ledger's own status tally — so a
// verifier can check "same set as `tide status`" instead of taking it on faith.
//
// Exit: 0 = all three faces ok · 1 = a face answered ok:false (honest error) ·
//       2 = usage / unreadable arguments. Never a silent zero.
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

import {
  ATTENTION_GROUPS,
  buildStoryPanorama,
  readActivityFeed,
  readAttentionQueue,
} from "../facet/tide-human-board.js";
import { buildBoard } from "./tide-blueprint.mjs";

const require = createRequire(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const argv = process.argv.slice(2);
const flag = (name, dflt = null) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : dflt;
};
const has = (name) => argv.includes(`--${name}`);

if (has("help") || argv.includes("-h")) {
  console.log("usage: node scripts/probe-human-board.mjs [--db <path>] [--json] [--root <dir>] [--change <id>] [--limit <n>] [--posture local|hosted]");
  process.exit(0);
}

const dbFile = path.resolve(String(flag("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"))));
const root = path.resolve(String(flag("root", REPO_ROOT)));
const change = flag("change", null);
const limit = flag("limit", null);
const postureFlag = String(flag("posture", "local")).toLowerCase();
const posture = postureFlag === "hosted"
  ? { localMode: false, reason: "probe_hosted" }
  : { localMode: true, reason: "probe_local" };

/** Raw status tally — the same set `tide status` prints, read independently. */
function ledgerStatusCounts(file) {
  if (!existsSync(file)) return { ok: true, missing: true, counts: {} };
  try {
    const Database = require("better-sqlite3");
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try {
      const rows = db.prepare("SELECT status, COUNT(*) AS c FROM task_ledger GROUP BY status").all();
      const counts = {};
      for (const r of rows) counts[r.status] = r.c;
      return { ok: true, missing: false, counts };
    } finally {
      db.close();
    }
  } catch (err) {
    return { ok: false, missing: false, error: String(err?.message ?? err).slice(0, 200) };
  }
}

const attention = readAttentionQueue({ dbFile, posture });
const activity = readActivityFeed({ dbFile, limit, change });
const ledger = ledgerStatusCounts(dbFile);

let stories;
try {
  // Never let a read face CREATE the ledger: wave-ledger's reader opens (and
  // initializes) the file on first use, so a missing DB is answered with zero
  // injected gates instead.
  const board = ledger.missing
    ? await buildBoard({ root, gates: new Map() })
    : await buildBoard({ root, dbPath: dbFile });
  stories = buildStoryPanorama({ board, root: board.root ?? root });
} catch (err) {
  stories = buildStoryPanorama({ root, error: { reason: "build_board_failed", detail: String(err?.message ?? err).slice(0, 200) } });
}

const summary = {
  db: dbFile,
  root,
  posture: posture.localMode ? "local" : "hosted",
  sampledAt: {
    attention: attention.sampledAt ?? null,
    activity: activity.sampledAt ?? null,
    stories: stories.sampledAt ?? null,
  },
  ledger,
  attention: {
    ok: attention.ok,
    order: Array.isArray(attention.groups) ? attention.groups.map((g) => g.id) : [],
    expectedOrder: [...ATTENTION_GROUPS],
    counts: attention.counts ?? null,
    total: attention.total ?? null,
    sources: attention.sources ?? [],
    intervention: attention.intervention ?? null,
    taskIds: Object.fromEntries(
      (attention.groups ?? []).map((g) => [g.id, g.items.map((i) => i.taskId)]),
    ),
    empty: attention.empty ?? null,
    error: attention.error ?? null,
  },
  stories: {
    ok: stories.ok,
    gateSource: stories.gateSource ?? null,
    verdictSource: stories.verdictSource ?? null,
    totals: stories.totals ?? null,
    order: (stories.groups ?? []).map((g) => g.domain),
    sources: stories.sources ?? [],
    empty: stories.empty ?? null,
    error: stories.error ?? null,
  },
  activity: {
    ok: activity.ok,
    total: activity.total ?? null,
    returned: activity.count ?? null,
    limit: activity.limit ?? null,
    sources: activity.sources ?? [],
    firstAt: activity.events?.[0]?.at ?? null,
    lastAt: activity.events?.[activity.events.length - 1]?.at ?? null,
    kinds: (activity.events ?? []).reduce((acc, e) => {
      acc[e.kind] = (acc[e.kind] ?? 0) + 1;
      return acc;
    }, {}),
    empty: activity.empty ?? null,
    error: activity.error ?? null,
  },
};

if (has("json")) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`human board probe — db=${summary.db}`);
  console.log(`  attention: ok=${attention.ok} order=${summary.attention.order.join(" → ") || "-"} total=${summary.attention.total}`);
  for (const g of attention.groups ?? []) {
    console.log(`    ${g.id.padEnd(16)} ${String(g.items.length).padStart(4)}  ${g.items.slice(0, 3).map((i) => i.taskId).join(", ")}${g.items.length > 3 ? ", …" : ""}`);
  }
  if (attention.error) console.log(`    ERROR: ${attention.error.reason}${attention.error.detail ? ` — ${attention.error.detail}` : ""}`);
  if (attention.empty) console.log(`    empty: ${attention.empty.reason}`);
  console.log(`  ledger:    ${ledger.ok ? JSON.stringify(ledger.counts) : `ERROR ${ledger.error}`}`);
  console.log(`  stories:   ok=${stories.ok} products=${stories.totals?.products ?? 0} stories=${stories.totals?.stories ?? 0} domains=${stories.totals?.domains ?? 0} gateSource=${stories.gateSource ?? "-"}`);
  console.log(`  activity:  ok=${activity.ok} total=${activity.total} returned=${activity.count} limit=${activity.limit}`);
  if (activity.empty) console.log(`    empty: ${activity.empty.reason}`);
  if (activity.error) console.log(`    ERROR: ${activity.error.reason}`);
  const errors = [attention, stories, activity].filter((f) => !f.ok);
  console.log(errors.length ? `  ✘ ${errors.length} face(s) not ok` : "  ✓ all three faces ok");
}

process.exitCode = attention.ok && stories.ok && activity.ok ? 0 : 1;
