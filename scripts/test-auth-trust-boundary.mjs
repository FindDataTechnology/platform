// Trust-boundary ledger check (extend-auth-trust-boundary-ledger /
// enumerate-auth-bridges-in-ledger).
//
// `auth` R7 enumerates every door an identity can come through. Three of those
// lists are machine-checkable against the implementation, and this file is the
// check that keeps them honest — the audit's root complaint was that the
// boundaries existed only in code comments, where nothing fails when the two
// sides drift:
//
//   1. the auth-exempt prefix table must equal `AUTH_EXEMPT_PREFIXES`;
//   2. no route may compare a caller-supplied shared secret with `!==`
//      (the constant-time rule; `pack-usage` was the one offender);
//   3. the internal-bridge table must equal `INTERNAL_BRIDGES` — the list R7
//      demanded and the spec did not have, so ten identity-stamping doors sat
//      in comments only.
//
// The identity-door table is prose by nature; this check only asserts it is
// present and populated, so a landing that deletes it fails here instead of
// silently shrinking the ledger.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(fileURLToPath(import.meta.url), "..", "..");
const SPEC = join(ROOT, "openspec/specs/auth/spec.md");

const { AUTH_EXEMPT_PREFIXES, AUTH_EXEMPT_PUBLIC, INTERNAL_BRIDGES } = await import("../server/auth.js");

// One row per prefix now: `| prefix | class | credential | fail posture | evidence |`.
function exemptRows(spec) {
  const start = spec.indexOf("**Auth-exempt prefixes.**");
  assert.notEqual(start, -1, "spec is missing the auth-exempt prefix ledger");
  const end = spec.indexOf("**Gateway machine doors.**", start);
  assert.notEqual(end, -1, "spec is missing the gateway machine-door ledger");
  return spec
    .slice(start, end)
    .split("\n")
    .filter((l) => l.startsWith("| `/"))
    .map((row) => {
      const cells = row.split("|").map((c) => c.trim());
      const prefix = (cells[1].match(/`([^`]+)`/) || [])[1];
      const evidence = /`([^`#]+)(?:#([^`]+))?`(?:\s*:\s*`([^`]+)`)?/.exec(cells[5] || "");
      return { row, prefix, klass: cells[2], credential: cells[3], posture: cells[4], evidence };
    });
}

test("ledger: the spec's exempt-prefix table equals AUTH_EXEMPT_PREFIXES", () => {
  const rows = exemptRows(readFileSync(SPEC, "utf8"));
  assert.deepEqual(
    [...AUTH_EXEMPT_PREFIXES].sort(),
    rows.map((r) => r.prefix).sort(),
    "auth.js AUTH_EXEMPT_PREFIXES and the spec's table have diverged — update both in one landing",
  );
});

test("ledger: every exempt prefix is classified and states its credential and fail posture", () => {
  const rows = exemptRows(readFileSync(SPEC, "utf8"));
  assert.equal(rows.length, AUTH_EXEMPT_PREFIXES.length);
  for (const { row, klass, credential, posture } of rows) {
    assert.ok(["public", "self-auth"].includes(klass), `missing class cell: ${row}`);
    assert.ok(credential && credential.length >= 3, `missing credential cell: ${row}`);
    assert.ok(posture && posture.length >= 3, `missing fail-posture cell: ${row}`);
  }
  assert.deepEqual(
    rows.filter((r) => r.klass === "public").map((r) => r.prefix).sort(),
    [...AUTH_EXEMPT_PUBLIC].sort(),
    "spec public rows must equal AUTH_EXEMPT_PUBLIC; every other exemption is self-auth",
  );
});

test("ledger: the identity-door table is present and populated", () => {
  const spec = readFileSync(SPEC, "utf8");
  const start = spec.indexOf("**Identity doors.**");
  assert.notEqual(start, -1);
  const block = spec.slice(start);
  const rows = block.split("\n").filter((l) => l.startsWith("| ") && !l.startsWith("| Door"));
  assert.ok(rows.length >= 10, `identity-door table has ${rows.length} rows, expected >= 10`);
  for (const door of ["gateway secret", "session cookie", "Mini-program", "Cell-owner", "Auth disabled"]) {
    assert.ok(block.includes(door), `identity-door ledger lost the "${door}" row`);
  }
});

// ── the internal bridges (enumerate-auth-bridges-in-ledger) ─────────────────
//
// R7 requires every bridge the gate opens to be written down with the identity
// it stamps, its verb/path scope and the attribution that keeps a forged
// loopback caller from acting as a name it supplies. The requirement existed;
// the table did not. These two tests are what would have failed.

// | `identity` | verb/path scope | attribution |
function documentedBridges(spec) {
  const start = spec.indexOf("**Internal bridges.**");
  assert.notEqual(start, -1, "spec is missing the internal-bridge ledger");
  const end = spec.indexOf("**Auth-exempt prefixes.**", start);
  assert.notEqual(end, -1, "spec is missing the auth-exempt prefix ledger");
  return spec
    .slice(start, end)
    .split("\n")
    .filter((line) => line.startsWith("| `"))
    .map((row) => {
      const cells = row.split("|").map((c) => c.trim());
      assert.ok(cells[1] && cells[1].length >= 3, `missing bridge identity: ${row}`);
      assert.ok(cells[2] && cells[2].length >= 3, `missing scope cell: ${row}`);
      assert.ok(cells[3] && cells[3].length >= 3, `missing attribution cell: ${row}`);
      return { email: (cells[1].match(/`([^`]+)`/) || [])[1], scope: cells[2], note: cells[3] };
    });
}

test("ledger: the spec's internal-bridge table equals INTERNAL_BRIDGES", () => {
  const documented = documentedBridges(readFileSync(SPEC, "utf8"));
  assert.deepEqual(
    documented.map((b) => b.email).sort(),
    INTERNAL_BRIDGES.map((b) => b.email).sort(),
    "server/auth.js INTERNAL_BRIDGES and the spec's bridge table have diverged — update both in one landing",
  );
});

test("ledger: every bridge states a real path scope and a real attribution", () => {
  // A placeholder attribution is the failure mode that matters: a bridge whose
  // row says nothing about route-side attribution is the one where a forged
  // loopback caller gets to name the identity it acts as.
  for (const bridge of documentedBridges(readFileSync(SPEC, "utf8"))) {
    assert.match(bridge.scope, /\/api/, `bridge ${bridge.email} names no path scope: ${bridge.scope}`);
    assert.ok(bridge.note.length >= 10, `bridge ${bridge.email} has a placeholder attribution: ${bridge.note}`);
  }
});

test("ledger: no route compares a shared secret with an equality operator", () => {
  // Scope: the route modules that own a self-authenticating door. A secret
  // compared with === or !== leaks a byte-by-byte timing signal; the platform's
  // one implementation is secretMatches.
  const dir = join(ROOT, "server/routes");
  const offenders = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".js")) continue;
    const text = readFileSync(join(dir, file), "utf8");
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      // `x !== \`Bearer ${token}\`` / `=== \`Bearer ${...}\`` — the anti-pattern.
      if (/(!==|===)\s*`Bearer \$\{/.test(line)) offenders.push(`${file}:${i + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, [], `use secretMatches for shared-secret comparison:\n${offenders.join("\n")}`);
});

// ── the locks behind the ledger ─────────────────────────────────────────────
//
// The original ledger tests only read the *text* of the table: adding an exempt
// prefix with no route, or deleting a route's credential check, left them green.
// These two tests read the source that implements the door. Each spec row names
// its evidence file, the path token it registers and (for self-auth doors) the
// credential check; the gate fails when any of those disappear.

// Strip only comments that begin a line: inline `/*` appears inside path
// strings (e.g. `/api/bots/webhook/*`), so a naive block-comment regex eats real
// code. Line-anchored removal keeps those strings intact.
const stripComments = (text) =>
  text.replace(/^\s*\/\/.*$/gm, "").replace(/^[ \t]*\/\*[\s\S]*?^[ \t]*\*\//gm, "");

const sourceFiles = () => {
  const files = [join(ROOT, "server.js"), join(ROOT, "server/local-agent-feed.js")];
  for (const dir of ["server/routes", "gateway"]) {
    for (const f of readdirSync(join(ROOT, dir))) {
      if (f.endsWith(".js") && !f.endsWith(".test.js")) files.push(join(ROOT, dir, f));
    }
  }
  return files;
};

// Route handler blocks: `app.<verb>( ... )` / `router.<verb>( ... )`, captured
// with balanced parentheses so middleware and the async body are one unit.
function routeBlocks() {
  const blocks = [];
  for (const file of sourceFiles()) {
    const text = readFileSync(file, "utf8");
    const re = /\b(?:app|router)\.(?:get|post|all|put|patch|delete|use)\s*\(/g;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      let depth = 1;
      let i = re.lastIndex;
      let quote = "";
      for (; i < text.length && depth > 0; i++) {
        const c = text[i];
        if (quote) {
          if (c === "\\") i++;
          else if (c === quote) quote = "";
          continue;
        }
        if (c === '"' || c === "'" || c === "`") quote = c;
        else if (c === "(") depth++;
        else if (c === ")") depth--;
      }
      const body = text.slice(m.index, i);
      const line = text.slice(0, m.index).split("\n").length;
      const paths = [...body.matchAll(/["'`](\/[^"'`$#]+)["'`]/g)].map((p) => p[1]);
      blocks.push({ file, line, body: stripComments(body), paths });
    }
  }
  return blocks;
}

test("gate: every self-auth exempt prefix has a live credential check in its route", () => {
  const rows = exemptRows(readFileSync(SPEC, "utf8"));
  const failures = [];
  for (const { prefix, klass, evidence } of rows) {
    if (!evidence || !evidence[1] || !evidence[2]) {
      if (klass !== "public") failures.push(`${prefix}: spec row names no evidence file/path`);
      continue;
    }
    const [, rel, pathToken] = evidence;
    const file = join(ROOT, rel);
    let code;
    try {
      // Imports are not evidence: `import { secretMatches }` survives when the
      // route's call is deleted. Drop them before looking for the check.
      code = stripComments(readFileSync(file, "utf8")).replace(/^import .*?;?$/gm, "");
    } catch {
      failures.push(`${prefix}: evidence file ${rel} is missing`);
      continue;
    }
    if (!code.includes(`"${pathToken}"`) && !code.includes(`'${pathToken}'`) && !code.includes(`\`${pathToken}`)) {
      failures.push(`${prefix}: ${rel} no longer registers ${pathToken}`);
      continue;
    }
    if (klass === "public") continue; // public assets carry no credential by design
    const check = evidence[3];
    if (!check || !code.includes(check)) {
      failures.push(`${prefix}: ${rel} no longer contains the credential check \`${check || "?"}\``);
    }
    if (!/\b(?:status|sendStatus)\((?:401|403|404|503)\)/.test(code)) {
      failures.push(`${prefix}: ${rel} has no 40x/503 refusal — no-credential requests must not get 2xx`);
    }
  }
  assert.deepEqual(failures, [], `exempt prefixes without a real lock:\n${failures.join("\n")}`);
});

test("gate: no INTERNAL_BRIDGES path is guarded by requireAdmin alone", () => {
  // A bridge identity has no admin role (composeAdmin only reads assignment /
  // groups). A handler whose only guard is ctx.requireAdmin therefore rejects
  // every registered bridge whenever auth is enabled — the registration is a
  // lie unless the route explicitly accepts its bridge first.
  const bridgePaths = new Map();
  for (const bridge of INTERNAL_BRIDGES) {
    for (const m of bridge.match.toString().matchAll(/"(\/api\/[^"*]+)"/g)) {
      const path = m[1].replace(/\/+$/, "");
      if (!bridgePaths.has(path)) bridgePaths.set(path, bridge.email);
    }
  }
  const failures = [];
  for (const block of routeBlocks()) {
    if (!/\bctx\.requireAdmin\s*\(/.test(block.body)) continue;
    if (/\binternalBridgeEmail\s*\(|req\.user\?\.internal/.test(block.body)) continue;
    for (const [path, email] of bridgePaths) {
      if (block.paths.some((p) => p.replace(/\/+$/, "") === path)) {
        failures.push(`${block.file}:${block.line} requires admin but bridge ${email} has no admin role (path ${path})`);
      }
    }
  }
  assert.deepEqual(failures, [], `registered bridges rejected by their own route:\n${failures.join("\n")}`);
});
