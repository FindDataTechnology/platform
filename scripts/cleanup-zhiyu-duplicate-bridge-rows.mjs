#!/usr/bin/env node
// ── One-off cleanup: duplicated fleet-report rows in ended rooms ─────────────
//
// Context (fix-zhiyu-room-lifecycle-and-bridge-watermark): the bridge used to
// keep its "already flowed" cursor on the transient sample object, so a report
// whose `at` never changed was re-appended every tick. Production accumulated
// 1018 copies of FOUR reports in one ended room. The code fix stops new ones;
// this script removes the existing plank.
//
// Runs against the zhiyu PostgreSQL schema (shared 5432 instance, default
// schema `zhiyu`; no SQLite path). Dry-run is the default and prints one line
// per (room, at) group. `--apply` deletes all but the first (lowest seq) row
// of each group. Scope is narrow on purpose: only rooms whose status is
// 'ended', only rows whose meta says bridge="report". Nothing else is touched.
//
//   ZHIYU_DATABASE_URL=postgresql://zhiyu@127.0.0.1:5432/zhiyu \
//     node scripts/cleanup-zhiyu-duplicate-bridge-rows.mjs [--pg <url>]
//       [--schema zhiyu] [--room <id>] [--apply]

import { openZhiyuDatabase } from "../lib/zhiyu-pg-store.js";

const args = process.argv.slice(2);
const has = (f) => args.includes(f);
const val = (f) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};

const apply = has("--apply");
const roomFilter = val("--room");
const pgUrl = val("--pg");
const schema = val("--schema") || process.env.ZHIYU_PG_SCHEMA || "zhiyu";

const { db } = openZhiyuDatabase({ pgUrl, schema });

const where = [
  "m.kind IN ('system','event')",
  "(m.meta::jsonb ->> 'bridge') = 'report'",
  "(m.meta::jsonb ->> 'at') IS NOT NULL",
  "r.status = 'ended'",
];
const params = [];
if (roomFilter) {
  where.push("m.room_id = ?");
  params.push(roomFilter);
}

const groups = db
  .prepare(
    `SELECT m.room_id AS roomId,
            (m.meta::jsonb ->> 'at') AS at,
            COUNT(*) AS n,
            MIN(m.seq) AS keepSeq,
            STRING_AGG(m.seq::text, ',' ORDER BY m.seq) AS seqs
       FROM zy_room_messages m
       JOIN zy_rooms r ON r.id = m.room_id
      WHERE ${where.join(" AND ")}
      GROUP BY m.room_id, (m.meta::jsonb ->> 'at')
     HAVING COUNT(*) > 1
      ORDER BY COUNT(*) DESC`,
  )
  .all(...params);

let totalDropped = 0;
for (const g of groups) {
  const keep = [];
  const drop = [];
  for (const s of String(g.seqs).split(",").map(Number)) (s === g.keepSeq ? keep : drop).push(s);
  totalDropped += drop.length;
  console.log(
    `[cleanup] room=${g.roomId} at=${g.at} rows=${g.n} keep=seq ${g.keepSeq} drop=${drop.length}` +
      (apply ? "" : "  (dry-run)"),
  );
}

if (groups.length === 0) {
  console.log("[cleanup] nothing to do — no duplicated report groups in ended rooms");
} else if (!apply) {
  console.log(`[cleanup] dry-run: ${groups.length} group(s), ${totalDropped} row(s) would be deleted`);
  console.log("[cleanup] re-run with --apply to delete (keeps the lowest seq of each group)");
} else {
  const del = db.prepare(
    `DELETE FROM zy_room_messages
      WHERE room_id = ?
        AND seq > ?
        AND (meta::jsonb ->> 'bridge') = 'report'
        AND (meta::jsonb ->> 'at') IS NOT DISTINCT FROM ?`,
  );
  let deleted = 0;
  const tx = db.transaction(() => {
    for (const g of groups) deleted += del.run(g.roomId, g.keepSeq, g.at).changes;
  });
  tx();
  console.log(`[cleanup] applied: deleted ${deleted} row(s) across ${groups.length} group(s)`);
}

db.close();
