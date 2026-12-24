#!/usr/bin/env node
// ── `facet msg` — Facet agent communication CLI (openspec: facet-agent-comm 1.3)
//
//   facet msg send --from role:tide-worker --to role:tide-steward \
//                  --form request --title "..." [--body "..."] [--refs a,b] \
//                  [--priority normal] [--due-at <epoch-ms>] [--dedupe-key k] \
//                  [--thread t] [--reply-to id] [--escalate-to addr]
//   facet msg inbox --to role:tide-steward [--limit N]
//   facet msg list [--state open] [--to addr] [--overdue] [--limit N]
//   facet msg ack <id> [--by addr]
//   facet msg reply <id> --from <addr> [--body "..."] [--title "..."]
//   facet msg resolve <id> [--by addr] [--note "..."]   → 结案并尝试晋升永忆（输出带 promotion）
//   facet msg promote <id> [--by addr]                  → 重试晋升（幂等；非候选 skipped=not_eligible）
//   facet msg scan [scan flags]           → scripts/tide-blocker-scan.mjs
//
// Common flags: --store <sqlite path> (fixture / offline), --now <epoch-ms>,
//               --json (accepted for symmetry — output is always one JSON line).
// Exit: 0 ok · 2 usage/invalid input · 1 operation failed (not_found, illegal…).
// Errors go to stderr as one JSON line: {"ok":false,"error":{"code","message"}}.

import { pathToFileURL } from "node:url";
import {
  AgentMessageError,
  parseAddress,
  formatAddress,
  createEnvelope,
  summarizeInbox,
} from "../lib/agent-message.js";
import { buildReplyEnvelope } from "../lib/agent-message-center.js";
import { openAgentMessageDb, createAgentMessageStore } from "../lib/agent-message-store.js";
import { promoteResolvedMessage } from "../lib/agent-message-promote.js";

const BOOL_FLAGS = new Set(["json", "overdue", "dry-run", "help"]);
const USAGE_CODES = new Set([
  "usage",
  "unknown_subcommand",
  "invalid_address",
  "invalid_address_kind",
  "invalid_address_id",
  "unknown_form",
  "missing_title",
  "invalid_priority",
  "invalid_due_at",
  "unknown_state",
  "missing_flag",
]);

const USAGE_TEXT = `facet msg — Facet agent messages (facet-agent-message/v0)
  send --from <addr> --to <addr> --form <notice|topic|alert|request|ask|handoff|delegate> --title <t> [--body <b>] [--refs a,b] [--priority low|normal|high|urgent] [--due-at ms] [--dedupe-key k] [--thread t] [--reply-to id] [--escalate-to addr]
  inbox --to <addr> [--limit N]
  list [--state <s>] [--to <addr>] [--overdue] [--limit N]
  ack <id> [--by <addr>]
  reply <id> --from <addr> [--body <b>] [--title <t>]
  resolve <id> [--by <addr>] [--note <text>]    结案 + 尝试晋升永忆（输出 promotion）
  promote <id>                                 重试晋升（幂等；无永忆配置 skipped=no_memory_config）
  scan [--since ms|iso] [--to role:tide-steward] [--from role:tide-worker] [--dry-run]
common: --store <sqlite path> · --now <epoch-ms> · --json`;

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

function openStore(args, env) {
  const handle = args.store
    ? openAgentMessageDb({ sqlitePath: String(args.store) })
    : openAgentMessageDb({ env });
  const store = createAgentMessageStore(handle.db);
  store.ensureSchema();
  return { store, backend: handle.backend };
}

function cleanAddress(value, flag) {
  if (value == null || value === "") throw new AgentMessageError("missing_flag", `missing --${flag} <kind:id>`);
  return formatAddress(parseAddress(value));
}

function write(stream, obj) {
  stream.write(JSON.stringify(obj) + "\n");
}

export async function msgMain(argv, { stdout = process.stdout, stderr = process.stderr, env = process.env } = {}) {
  try {
    if (argv[0] === "scan") {
      const mod = await import("./tide-blocker-scan.mjs");
      return (await mod.scanMain(argv.slice(1), { stdout, stderr, env })) || 0;
    }
    const args = parseArgs(argv);
    const sub = args._[0];
    if (!sub || args.help) {
      write(stdout, { ok: true, usage: USAGE_TEXT });
      return 0;
    }
    const now = nowOf(args);

    if (sub === "send") {
      const { store, backend } = openStore(args, env);
      const from = cleanAddress(args.from, "from");
      const to = cleanAddress(args.to, "to");
      if (args.form == null || args.form === "") throw new AgentMessageError("missing_flag", "missing --form");
      if (args.title == null || args.title === "") throw new AgentMessageError("missing_title", "missing --title");
      const refs = args.refs == null ? [] : String(args.refs).split(",").map((s) => s.trim()).filter(Boolean);
      const envelope = createEnvelope(
        {
          from,
          to,
          form: args.form,
          title: args.title,
          body: args.body ?? "",
          refs,
          priority: args.priority,
          dueAt: args["due-at"] == null ? undefined : Number(args["due-at"]),
          dedupeKey: args["dedupe-key"],
          threadId: args.thread,
          replyTo: args["reply-to"],
          escalateTo: args["escalate-to"],
        },
        { now },
      );
      const res = store.insert(envelope);
      write(stdout, { ok: true, backend, created: res.created, merged: res.merged, message: res.message });
      return 0;
    }

    if (sub === "inbox") {
      const { store, backend } = openStore(args, env);
      const to = cleanAddress(args.to, "to");
      const limit = args.limit == null ? 50 : Math.max(1, Math.min(500, Number(args.limit) || 50));
      const messages = store.listInbox({ to, limit: 500 });
      const summary = summarizeInbox(messages, { now, limit });
      write(stdout, {
        ok: true,
        backend,
        to: formatAddress(to),
        count: Math.min(messages.length, limit),
        total: messages.length,
        open: summary.open,
        overdue: summary.overdue,
        messages: messages.slice(0, limit),
        top: summary.top,
      });
      return 0;
    }

    if (sub === "list") {
      const { store, backend } = openStore(args, env);
      const limit = args.limit == null ? 100 : Math.max(1, Math.min(1000, Number(args.limit) || 100));
      if (args.overdue) {
        const all = store.overdue(now);
        write(stdout, { ok: true, backend, overdue: true, count: all.length, messages: all.slice(0, limit) });
        return 0;
      }
      const states = args.state ? [String(args.state)] : null;
      if (states && !["open", "acked", "answered", "resolved", "expired"].includes(states[0])) {
        throw new AgentMessageError("unknown_state", `unknown state ${JSON.stringify(args.state)}`);
      }
      const to = args.to == null ? null : cleanAddress(args.to, "to");
      const messages = store.listAll({ states, to, limit });
      write(stdout, { ok: true, backend, count: messages.length, messages });
      return 0;
    }

    if (sub === "ack" || sub === "resolve") {
      const id = args._[1];
      if (!id) throw new AgentMessageError("missing_flag", `missing message id: msg ${sub} <id>`);
      const { store, backend } = openStore(args, env);
      const by = cleanAddress(args.by || env.FACET_AGENT_ID || "role:tide-steward", "by");
      if (sub === "ack") {
        const message = store.transition(id, "acked", { by, now });
        write(stdout, { ok: true, backend, message });
        return 0;
      }
      const message = store.transition(id, "resolved", { by, now, note: args.note ?? null });
      // 结案之后才尝试晋升：promotion 永不影响 resolve 的成功（degrade-open，见 design §3.4）。
      const promotion = await promoteResolvedMessage(message, { env, now });
      write(stdout, { ok: true, backend, message, promotion });
      return 0;
    }

    if (sub === "promote") {
      const id = args._[1];
      if (!id) throw new AgentMessageError("missing_flag", "missing message id: msg promote <id>");
      const { store, backend } = openStore(args, env);
      const message = store.getById(id);
      if (!message) throw new AgentMessageError("not_found", `no message ${id}`);
      // 幂等：已晋升的返回 skipped=already_promoted；非候选 skipped=not_eligible。
      const promotion = await promoteResolvedMessage(message, { env, now });
      write(stdout, { ok: true, backend, id, state: message.state, promotion });
      return 0;
    }

    if (sub === "reply") {
      const id = args._[1];
      if (!id) throw new AgentMessageError("missing_flag", "missing message id: msg reply <id> --from <addr>");
      const { store, backend } = openStore(args, env);
      const parent = store.getById(id);
      if (!parent) throw new AgentMessageError("not_found", `no message ${id}`);
      const from = cleanAddress(args.from || env.FACET_AGENT_ID || "role:tide-steward", "from");
      // Same helper the HTTP route uses (one reply envelope + one atomic
      // insert/parent-transition path, no duplicate state-machine logic).
      const replyEnv = buildReplyEnvelope(parent, { from, body: args.body ?? "", title: args.title || null, now });
      const res = store.reply(parent.id, replyEnv, { by: from, now });
      write(stdout, { ok: true, backend, created: res.created, reply: res.reply, parent: res.parent });
      return 0;
    }

    throw new AgentMessageError("unknown_subcommand", `unknown subcommand ${JSON.stringify(sub)}; try: send|inbox|list|ack|reply|resolve|promote|scan`);
  } catch (err) {
    const code = err instanceof AgentMessageError ? err.code : "internal_error";
    const exitCode = USAGE_CODES.has(code) ? 2 : 1;
    write(stderr, { ok: false, error: { code, message: String(err?.message ?? err).slice(0, 500) } });
    return exitCode;
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  msgMain(process.argv.slice(2)).then((code) => process.exit(code));
}