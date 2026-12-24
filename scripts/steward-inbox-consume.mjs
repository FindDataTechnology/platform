#!/usr/bin/env node
// ── steward-inbox-consume — 消费 role:tide-steward 收件箱（facet-agent-comm 值守闭环）──
//
// Deterministic triage of tide-blocker requests in the steward inbox against
// the Tide ledger facts (changes.phase / task_ledger.status):
//   change archived | task done|cancelled → resolve (note `steward-triage: …`)
//   still in flight                       → ack (claimed, no longer overdue)
//   anything else                         → keep
//
//   node scripts/steward-inbox-consume.mjs [--apply] [--limit N]
//        [--to role:tide-steward] [--by role:tide-steward]
//        [--facts facts.json] [--store <sqlite path>] [--now <ms>] [--json]
//
// --facts {"changes":{"<id>":"archived"},"tasks":{"<task>":"done"}} skips the
// Tide PG read (fixtures / offline). Without it the shared tide PG bridge is
// used; no Tide target → ok:false (nothing is written).
// Exit: 0 ok · 2 usage · 1 runtime. Output: one JSON line on stdout.

import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { AgentMessageError, parseAddress, formatAddress } from "../lib/agent-message.js";
import { consumeStewardInbox } from "../lib/steward-inbox-consume.js";

const BOOL_FLAGS = new Set(["apply", "json", "help"]);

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

function write(stream, obj) {
  stream.write(`${JSON.stringify(obj)}\n`);
}

export function consumeCliMain(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      write(stdout, {
        ok: true,
        usage: "steward-inbox-consume [--apply] [--limit N] [--to role:tide-steward] [--by addr] [--facts facts.json] [--store path] [--now ms] [--json]",
      });
      return 0;
    }
    const to = parseAddress(args.to || "role:tide-steward");
    if (to.kind !== "role") throw new AgentMessageError("invalid_address_kind", "--to must be a role:<id> address");
    const by = formatAddress(parseAddress(args.by || "role:tide-steward"));
    const limit = args.limit == null ? 200 : Number(args.limit);
    if (!Number.isFinite(limit) || limit <= 0) throw new AgentMessageError("usage", `--limit must be a positive number (got ${args.limit})`);
    let now = Date.now();
    if (args.now != null) {
      now = Number(args.now);
      if (!Number.isFinite(now) || now <= 0) throw new AgentMessageError("usage", `--now must be epoch-ms (got ${args.now})`);
    }
    let facts = null;
    if (args.facts) {
      const doc = JSON.parse(fs.readFileSync(String(args.facts), "utf8"));
      facts = { ok: true, changes: doc?.changes ?? {}, tasks: doc?.tasks ?? {} };
    }
    const result = consumeStewardInbox({
      env,
      sqlitePath: args.store ? String(args.store) : null,
      role: to.id,
      limit,
      apply: Boolean(args.apply),
      now,
      by,
      facts,
    });
    write(stdout, result);
    return result.ok ? 0 : 1;
  } catch (err) {
    const code = err instanceof AgentMessageError ? err.code : "internal_error";
    write(stderr, { ok: false, error: { code, message: String(err?.message ?? err).slice(0, 500) } });
    return code === "internal_error" ? 1 : 2;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) process.exit(consumeCliMain(process.argv.slice(2)));