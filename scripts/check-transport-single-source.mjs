#!/usr/bin/env node
// ── transport single-source gate (openspec: unify-conversation-surface, task 8.1) ──
//
// Stream transport lives behind the adapter/transport layer. This gate fails
// when a browser module hand-rolls the wire instead of using it:
//   direct-eventsource — constructs `new EventSource(...)` outside the transport
//   raw-stream-reader  — calls `.getReader()` to parse a stream by hand
//   raw-a2a-stream     — names the JSON-RPC `message/stream` method (raw A2A SSE)
//
// Approved transport module: web/src/lib/zhiyu-room-transport.ts — it owns the
// room subscription (buffering, cursor, reconnect) and takes the EventSource
// factory by injection.
//
// Accounted debt (allowlisted below, NOT "fixed" by excluding the file):
//   lib/team-a2a.ts          — hand-parsed A2A SSE; retires when the team-call
//                              answer moves to the shared conversation layer
//                              (proposal P2 / D3 A2A adapter).
//   pages/ZhiyuRoomPage.tsx  — constructs the DOM EventSource and injects it into
//   pages/ZhiyuEmbedPage.tsx   createEventSourceTransport. The subscription logic
//                              is already shared; the construction site disappears
//                              when tasks 5.2/5.3 move it into the transport.
//
// Usage: node scripts/check-transport-single-source.mjs [root]
// Exits 1 on a violation, 0 otherwise.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(here, "../web/src");

/** Files allowed to speak the wire directly — the transport layer itself. */
export const TRANSPORT_MODULES = new Set(["lib/zhiyu-room-transport.ts"]);

/** Known legitimate sites, each with the rule it is allowed to break. */
export const ALLOWLIST = new Map([
  [
    "lib/team-a2a.ts",
    {
      rules: ["raw-stream-reader", "raw-a2a-stream"],
      reason: "hand-parsed A2A SSE; retires with team-call move to conversation layer (P2/D3)",
    },
  ],
  [
    "pages/ZhiyuRoomPage.tsx",
    {
      rules: ["direct-eventsource"],
      reason: "injects DOM EventSource into shared transport; construction moves there in 5.2/5.3",
    },
  ],
  [
    "pages/ZhiyuEmbedPage.tsx",
    {
      rules: ["direct-eventsource"],
      reason: "injects DOM EventSource into shared transport; construction moves there in 5.2/5.3",
    },
  ],
]);

const RULES = [
  { rule: "direct-eventsource", re: /new\s+EventSource\s*\(/ },
  { rule: "raw-stream-reader", re: /\.getReader\s*\(/ },
  { rule: "raw-a2a-stream", re: /["']message\/stream["']/ },
];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** @returns {{file: string, rule: string, detail: string}[]} */
export function scanTransportSingleSource(root = DEFAULT_ROOT) {
  const violations = [];
  for (const full of walk(root)) {
    const rel = path.relative(root, full).split(path.sep).join("/");
    if (TRANSPORT_MODULES.has(rel)) continue;
    const allowed = ALLOWLIST.get(rel)?.rules ?? [];
    const body = fs.readFileSync(full, "utf8");
    for (const { rule, re } of RULES) {
      if (allowed.includes(rule)) continue;
      if (re.test(body)) {
        violations.push({ file: rel, rule, detail: `bypasses the transport layer (${rule})` });
      }
    }
  }
  return violations;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_ROOT;
  const violations = scanTransportSingleSource(root);
  for (const v of violations) console.error(`${v.rule}: ${v.file} — ${v.detail}`);
  if (violations.length > 0) {
    console.error(`\ntransport single-source gate: ${violations.length} violation(s)`);
    process.exit(1);
  }
  console.log("transport single-source gate: ok");
}
