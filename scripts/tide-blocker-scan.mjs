#!/usr/bin/env node
// ── tide-blocker-scan — Tide 收尾发言 → Facet 收件箱 (facet-agent-comm 2.1) ──
//
// Reads Tide worker closing summaries (tide_session_closings.summary in the
// tide PG ledger) — or a JSON fixture — extracts blocker sentences
// (lib/tide-blocker-extract.js) and posts them as `request` messages to
// role:tide-steward in the Facet agent-message store (PG `facet` db, SQLite
// fallback / --store fixture). Same blocker → same dedupeKey → merged.
//
//   node scripts/tide-blocker-scan.mjs [--since <ms|24h|iso>] [--limit N]
//        [--to role:tide-steward] [--from role:tide-worker]
//        [--dry-run] [--json] [--now <ms>] [--store <sqlite path>]
//        [--from-json <fixture.json>]
//
// Exit: 0 ok · 2 usage · 1 runtime (no PG target, store failure).
// Output: one JSON line on stdout.

import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { AgentMessageError, createEnvelope, parseAddress, formatAddress } from "../lib/agent-message.js";
import { openAgentMessageDb, createAgentMessageStore } from "../lib/agent-message-store.js";
import { extractBlockers } from "../lib/tide-blocker-extract.js";
import { pgSyncDb } from "../lib/tide-sync-db.js";

const BOOL_FLAGS = new Set(["dry-run", "json", "help"]);
const HOUR = 3600_000;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    if (eq > 0) {
      out[a.slice(2, eq)] = a.slice(eq + 1);
      continue;
    }
    const key = a.slice(2);
    if (BOOL_FLAGS.has(key)) {
      out[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new AgentMessageError("missing_flag", `flag --${key} needs a value`);
    }
    out[key] = next;
    i++;
  }
  return out;
}

function nowOf(args) {
  if (args.now == null) return Date.now();
  const n = Number(args.now);
  if (!Number.isFinite(n) || n <= 0) throw new AgentMessageError("usage", `--now must be epoch-ms (got ${args.now})`);
  return n;
}

/** --since accepts epoch ms, "24h"/"90m"/"7d", or an ISO date. */
export function parseSince(raw, now) {
  if (raw == null || raw === "") return now - 24 * HOUR;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) return Number(s);
  const m = /^(\d+)([mhd])$/.exec(s);
  if (m) {
    const mult = m[2] === "m" ? 60_000 : m[2] === "h" ? HOUR : 24 * HOUR;
    return now - Number(m[1]) * mult;
  }
  const t = Date.parse(s);
  if (!Number.isFinite(t)) throw new AgentMessageError("usage", `--since must be epoch-ms, 24h/90m/7d or ISO date (got ${raw})`);
  return t;
}

function loadRows(args, { since, limit }) {
  if (args["from-json"]) {
    const doc = JSON.parse(fs.readFileSync(String(args["from-json"]), "utf8"));
    const rows = Array.isArray(doc) ? doc : Array.isArray(doc?.rows) ? doc.rows : null;
    if (!rows) throw new AgentMessageError("invalid_fixture", "--from-json must be a JSON array (or {rows:[...]})");
    const kept = rows.filter((r) => Number(r?.settled_at ?? r?.at ?? 0) >= since);
    return { source: "fixture", rows: kept.slice(0, limit) };
  }
  const db = pgSyncDb();
  if (!db) throw new AgentMessageError("no_pg_target", "no tide PG target configured (set TIDE_PG_HOST/TIDE_PG_PORT/TIDE_PG_DATABASE/TIDE_PG_USER) — or pass --from-json");
  const rows = db.prepare(
    `SELECT task_id, change_id, settled_at AS at, summary AS text
       FROM tide_session_closings
      WHERE settled_at >= ? AND summary IS NOT NULL AND length(summary) >= 20
      ORDER BY settled_at DESC
      LIMIT ?`,
  ).all(since, limit);
  return { source: "pg", rows };
}

function write(stream, obj) {
  stream.write(JSON.stringify(obj) + "\n");
}

export async function scanMain(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      write(stdout, { ok: true, usage: "tide-blocker-scan [--since ms|24h|iso] [--limit N] [--to addr] [--from addr] [--dry-run] [--json] [--now ms] [--store path] [--from-json fixture.json]" });
      return 0;
    }
    const now = nowOf(args);
    const since = parseSince(args.since, now);
    const limit = Math.max(1, Math.min(5000, Number(args.limit ?? 500) || 500));
    const to = formatAddress(parseAddress(args.to || "role:tide-steward"));
    const from = formatAddress(parseAddress(args.from || "role:tide-worker"));

    const { source, rows } = loadRows(args, { since, limit });

    const byCategory = {};
    let scanned = 0;
    let extracted = 0;

    let store = null;
    let backend = null;
    if (!args["dry-run"]) {
      const handle = args.store
        ? openAgentMessageDb({ sqlitePath: String(args.store) })
        : openAgentMessageDb({ env });
      backend = handle.backend;
      store = createAgentMessageStore(handle.db);
      store.ensureSchema();
    }

    let created = 0;
    let merged = 0;
    let wouldCreate = 0;

    for (const row of rows) {
      scanned += 1;
      const text = row.text ?? row.summary ?? "";
      const taskId = String(row.task_id ?? "").trim();
      const changeId = String(row.change_id ?? "").trim();
      const settledAt = Number(row.settled_at ?? row.at ?? 0) || now;
      const blockers = extractBlockers(text);
      for (const b of blockers) {
        extracted += 1;
        byCategory[b.category] = (byCategory[b.category] ?? 0) + 1;
        const dedupeKey = `tide-blocker:${b.category}:${b.fingerprint}`;
        const refs = [];
        if (taskId) refs.push(`task:${taskId}`);
        if (changeId) refs.push(`change:${changeId}`);
        const envelope = createEnvelope(
          {
            from,
            to,
            form: "request",
            title: `[${b.category}] ${b.text}`,
            body: b.text,
            refs,
            dedupeKey,
          },
          { now: settledAt },
        );
        if (args["dry-run"]) {
          wouldCreate += 1;
          continue;
        }
        const res = store.insert(envelope);
        if (res.created) created += 1;
        else merged += 1;
      }
    }

    write(stdout, {
      ok: true,
      dryRun: Boolean(args["dry-run"]),
      source,
      backend,
      since,
      scanned,
      extracted,
      created: args["dry-run"] ? 0 : created,
      merged: args["dry-run"] ? 0 : merged,
      wouldCreate: args["dry-run"] ? wouldCreate : undefined,
      byCategory,
      to,
      from,
    });
    return 0;
  } catch (err) {
    const code = err instanceof AgentMessageError ? err.code : "internal_error";
    const usage = ["usage", "missing_flag", "invalid_address", "invalid_address_kind", "invalid_address_id"].includes(code);
    write(stderr, { ok: false, error: { code, message: String(err?.message ?? err).slice(0, 500) } });
    return usage ? 2 : 1;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  scanMain(process.argv.slice(2)).then((code) => process.exit(code));
}