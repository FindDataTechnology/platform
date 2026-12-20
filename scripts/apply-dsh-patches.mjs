#!/usr/bin/env node
// Apply the platform's dsh-mcp-client connection patch to an installed tree.
//
// Why a patch and not a fork: `@deepseek-ai/dsh-mcp-client` is an upstream npm
// package pinned by dsh-matrix/package-lock.json; the defect lives in its
// compiled `lib/types/connection.js`, which the platform cannot reach through
// config. The two failure paths that end a server's life for the whole child
// generation are:
//
//   1. `catch` in connectGeneration: `if (disposed || !confirmed) return;`
//      — an unconfirmed close returns BEFORE scheduleReconnect, so the server
//        never retries;
//   2. `lost`: the same shape (`if (confirmed) scheduleReconnect(...)`), plus
//      `closureFailure` is left set, which makes `isStopped()` true and blocks
//      every later generation.
//
// Measured 2026-12-08 on cell 3fdc / pod platform-5b447667cc-x5wbz: endpoint
// healthy (401 unauth / 200 auth, handshake 1.57–2.95s), budget 4000ms, the
// child stayed `server is disconnected (fd-commitment-registry)` forever and
// never re-attempted. The patch keeps the bounded ladder and maxAttempts
// semantics (it calls the SAME scheduleReconnect), clears the poisoned
// closureFailure only after recording it in the status cell, and logs the
// unconfirmed close so the roster can surface `lastError`.
//
// Usage: node scripts/apply-dsh-patches.mjs [--tree <root>] [--check]
//   <root> is the install root that owns node_modules (default /opt/dsh, then
//   this repo's own tree). Exit codes: 0 applied/already/verified, 1 --check
//   found it unapplied, 2 the installed file does not match the patch context.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const PATCH = join(REPO, "patches", "dsh-mcp-client-0.2.2-rc.5-connection.patch");
const PACKAGE = join("node_modules", "@deepseek-ai", "dsh-mcp-client");
const TARGET = join(PACKAGE, "lib", "types", "connection.js");
const MARKER = "platform-patch: reconnect-after-unclosed-close";

function parseArgs(argv) {
  const out = { tree: null, check: false, reverse: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") out.check = true;
    else if (a === "--reverse") out.reverse = true;
    else if (a === "--tree") out.tree = argv[++i];
    else if (a.startsWith("--tree=")) out.tree = a.slice(7);
    else throw new Error(`unknown argument: ${a}`);
  }
  return out;
}

// Parse a single-file unified diff into [{ remove: [lines], add: [lines] }].
function parsePatch(text) {
  const lines = text.split("\n");
  const hunks = [];
  let current = null;
  for (const line of lines) {
    if (line.startsWith("--- ") || line.startsWith("+++ ") || line.startsWith("diff ")) continue;
    const m = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(line);
    if (m) { current = { remove: [], add: [] }; hunks.push(current); continue; }
    if (current === null) continue;
    if (line.startsWith("\\")) continue; // "\ No newline at end of file"
    const body = line.slice(1);
    if (line.startsWith("-")) current.remove.push(body);
    else if (line.startsWith("+")) current.add.push(body);
    else if (line.startsWith(" ") || line === "") { current.remove.push(body); current.add.push(body); }
  }
  if (!hunks.length) throw new Error("patch has no hunks");
  return hunks;
}

function applyHunks(source, hunks, reverse = false) {
  let text = source;
  for (const hunk of hunks) {
    const from = (reverse ? hunk.add : hunk.remove).join("\n");
    const to = (reverse ? hunk.remove : hunk.add).join("\n");
    const count = text.split(from).length - 1;
    if (count !== 1) throw new Error(`hunk context matched ${count} times (expected 1):\n${from.slice(0, 160)}…`);
    text = text.replace(from, to);
  }
  return text;
}

const args = parseArgs(process.argv.slice(2));
const roots = args.tree ? [resolve(args.tree)] : ["/opt/dsh", REPO];
const root = roots.find((r) => existsSync(join(r, TARGET)));
if (!root) {
  console.error(`[dsh-patch] dsh-mcp-client not installed under: ${roots.join(", ")}`);
  process.exit(2);
}
const file = join(root, TARGET);
const before = readFileSync(file, "utf8");
const applied = before.includes(MARKER);

if (args.check) {
  const ok = args.reverse ? !applied : applied;
  if (ok) { console.log(`[dsh-patch] verified ${args.reverse ? "pristine" : "patched"}: ${file}`); process.exit(0); }
  console.error(`[dsh-patch] ${args.reverse ? "still patched" : "NOT patched"}: ${file}`);
  process.exit(1);
}
if (applied && !args.reverse) {
  console.log(`[dsh-patch] already applied: ${file}`);
  process.exit(0);
}

let after;
try {
  after = applyHunks(before, parsePatch(readFileSync(PATCH, "utf8")), args.reverse);
} catch (err) {
  console.error(`[dsh-patch] ${root}: ${err.message}`);
  console.error("[dsh-patch] the installed version drifted from 0.2.2-rc.5; re-generate the patch against the locked version");
  process.exit(2);
}
writeFileSync(file, after);
console.log(`[dsh-patch] ${args.reverse ? "reverted" : "applied"} reconnect-after-unclosed-close → ${file}`);