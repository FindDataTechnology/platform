#!/usr/bin/env node
// ── zhiyu-comm-deliver — 把一条 agent_messages 投递到智语房间（add-zhiyu-agent-comm-adapter 3.2）
//
//   node scripts/zhiyu-comm-deliver.mjs <message-id> [--store <sqlite path>] [--json]
//
// Reads ONE ledger message and projects it into its zhiyu room (the message's
// refs must carry `zhiyu_room:<id>`) through the platform adapter. The ledger
// stays the only ledger; the room row is a projection.
//
// Exit: 0 ok or duplicate · 1 not found / skipped (no room ref, no identity) /
//       delivery error · 2 usage.
// stdout is one JSON line: {ok:true,id,delivery:{...}} or {ok:false,...}.

import { pathToFileURL } from "node:url";
import { openAgentMessageDb, createAgentMessageStore } from "../lib/agent-message-store.js";
import { deliverMessageToZhiyu } from "../lib/zhiyu-comm-adapter.js";

const USAGE = "usage: zhiyu-comm-deliver.mjs <message-id> [--store <sqlite path>]";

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
    if (key === "json" || key === "help") {
      out[key] = true;
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      out[key] = null; // reported as usage below
      continue;
    }
    out[key] = next;
    i += 1;
  }
  return out;
}

export async function deliverMain(argv, { stdout = process.stdout, env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const write = (obj) => stdout.write(JSON.stringify(obj) + "\n");
  const args = parseArgs(argv);
  const id = args._[0];
  if (!id || args.help || args.store === null) {
    write({ ok: false, error: { code: "usage", message: USAGE } });
    return 2;
  }
  let store;
  try {
    const handle = args.store ? openAgentMessageDb({ sqlitePath: String(args.store) }) : openAgentMessageDb({ env });
    store = createAgentMessageStore(handle.db);
    store.ensureSchema();
  } catch (err) {
    write({ ok: false, id, error: { code: "store_unavailable", message: String(err?.message ?? err).slice(0, 500) } });
    return 1;
  }

  let message;
  try {
    message = store.getById(id);
  } catch (err) {
    write({ ok: false, id, error: { code: "store_error", message: String(err?.message ?? err).slice(0, 500) } });
    return 1;
  }
  if (!message) {
    write({ ok: false, id, error: { code: "not_found", message: `no message ${id}` } });
    return 1;
  }

  const delivery = await deliverMessageToZhiyu(message, { env, fetchImpl });
  if (delivery.ok) {
    write({ ok: true, id, delivery });
    return 0;
  }
  write({
    ok: false,
    id,
    delivery,
    error: {
      code: delivery.skipped ? "skipped" : "delivery_failed",
      message: delivery.skipped || delivery.error || "delivery failed",
    },
  });
  return 1;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  deliverMain(process.argv.slice(2)).then((code) => process.exit(code));
}