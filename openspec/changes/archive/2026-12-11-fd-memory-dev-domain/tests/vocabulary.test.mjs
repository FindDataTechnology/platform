#!/usr/bin/env node
// ── fd-memory-dev-domain — vocabulary & manifest (tasks 1.2, 1.3) ────────────
//
//   node --test openspec/changes/fd-memory-dev-domain/tests/vocabulary.test.mjs
//
// What this pins:
//   · `dev` is two keys — `wave`, `change` — on BOTH sides of the pack/memory
//     boundary, compared against the sibling's own export rather than a retyped
//     list (a copy in a test would be a fourth implementation of one set).
//   · a one-sided edit is named: the comparison reports which side is missing
//     which key, so the failure reads as "add the key here", not as a diff blob.
//   · the manifest face accepts `schema.key_by: wave|change` and refuses an
//     unknown key with the FULL vocabulary in the message (no silent fallback).
//   · a pack cannot name its own domain (`schema.domain: tide`), and a declared
//     domain must agree with the declared key.
//
// The sibling checkout is optional: a missing fd-memory/fd-agent-graph makes the
// cross-repo assertions SKIP loudly rather than pass silently.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAAS = join(HERE, "..", "..", "..", "..");
const WORKSPACE = join(PAAS, "..");
const FD_MEMORY_POLICY = join(WORKSPACE, "fd-memory", "src", "policy.ts");
const FD_AGENT_GRAPH = join(WORKSPACE, "fd-agent-graph");

const paas = await import(join(PAAS, "lib", "pack-memory.js"));
const { validatePackManifest } = await import(join(PAAS, "lib", "pack-manifest.js"));
const { compilePackMemoryPolicy } = await import(join(PAAS, "lib", "pack-memory-policy.js"));

const LEGACY_KEYS = ["instrument", "party", "case_no", "supplier", "sku"];
const DEV_KEYS = ["wave", "change"];

/**
 * Compare the same closed set as seen by two implementations.
 *
 * Returns `{ok}` or `{ok:false, error}` where the error NAMES the side and the
 * key — the difference between a gate a developer can act on and one that only
 * says "not equal".
 */
function diffVocabulary(sides) {
  const names = Object.keys(sides);
  const union = [...new Set(names.flatMap((n) => sides[n]))].sort();
  const problems = [];
  for (const key of union) {
    for (const name of names) {
      if (!sides[name].includes(key)) problems.push(`  · ${name} is missing ${JSON.stringify(key)}`);
    }
  }
  if (problems.length === 0) return { ok: true };
  return {
    ok: false,
    error: `domain vocabulary drift:\n${problems.join("\n")}\nfix the side named above; the set is closed and both halves must list the same keys`,
  };
}

test("legacy five keys keep their exact domains — nothing is reclassified", () => {
  assert.deepEqual([...paas.DOMAIN_KEY_VOCABULARY].sort(), [...LEGACY_KEYS, ...DEV_KEYS].sort());
  assert.deepEqual(
    Object.fromEntries(LEGACY_KEYS.map((k) => [k, paas.domainOfKey(k)])),
    { instrument: "invest", party: "lex", case_no: "lex", supplier: "erp", sku: "erp" },
  );
});

test("1.2 dev is two keys on the pack face", () => {
  assert.deepEqual(paas.DOMAIN_KEYS_BY_DOMAIN.dev, DEV_KEYS);
  assert.equal(paas.domainOfKey("wave"), "dev");
  assert.equal(paas.domainOfKey("change"), "dev");
});

test("1.2 fd-memory's policy vocabulary equals the pack face", async (t) => {
  if (!existsSync(FD_MEMORY_POLICY)) {
    return t.skip("fd-memory sibling not checked out — cross-repo parity not asserted here");
  }
  const fdm = await import(FD_MEMORY_POLICY);
  const verdict = diffVocabulary({
    "fd-memory/src/policy.ts": [...fdm.DOMAIN_KEY_VOCABULARY],
    "paas/lib/pack-memory.js": [...paas.DOMAIN_KEY_VOCABULARY],
  });
  assert.equal(verdict.ok, true, verdict.error);
  // The dev pair must be on BOTH sides, not merely absent from both.
  for (const key of DEV_KEYS) {
    assert.ok(fdm.DOMAIN_KEY_VOCABULARY.includes(key), `fd-memory is missing ${key}`);
  }
});

/** fd-agent-graph needs 3.11+; the system python here can be older, so ask first. */
function python311() {
  try {
    const v = execFileSync("python3", ["-c", "import sys;print('%d.%d' % sys.version_info[:2])"], { encoding: "utf8" }).trim();
    const [major, minor] = v.split(".").map(Number);
    return major > 3 || (major === 3 && minor >= 11);
  } catch {
    return false;
  }
}

test("1.2 fd-agent-graph's python vocabulary equals both JS sides", async (t) => {
  if (!existsSync(join(FD_AGENT_GRAPH, "fd_agent_graph", "memory_decl.py"))) {
    return t.skip("fd-agent-graph sibling not checked out");
  }
  if (!python311()) {
    return t.skip("python3 < 3.11 — fd_agent_graph.memory_decl refuses to import; python leg not asserted here");
  }
  const probe = `
import json, sys
sys.path.insert(0, ${JSON.stringify(FD_AGENT_GRAPH)})
from fd_agent_graph import memory_decl as m
print(json.dumps(sorted(m.DOMAIN_KEY_VOCABULARY)))
`;
  const pythonKeys = JSON.parse(execFileSync("python3", ["-c", probe], { encoding: "utf8" }));
  const verdict = diffVocabulary({
    "fd-agent-graph/memory_decl.py": pythonKeys,
    "paas/lib/pack-memory.js": [...paas.DOMAIN_KEY_VOCABULARY],
  });
  assert.equal(verdict.ok, true, verdict.error);
});

test("1.2 a one-sided edit is reported by side and by key", () => {
  // The real pair is green (asserted above). What must also hold is that a
  // one-sided edit FAILS with an actionable message rather than a boolean — the
  // exact state a half-run change leaves behind.
  const oneSided = diffVocabulary({
    "fd-memory/src/policy.ts": [...LEGACY_KEYS, ...DEV_KEYS],
    "paas/lib/pack-memory.js": [...LEGACY_KEYS],
  });
  assert.equal(oneSided.ok, false);
  assert.match(oneSided.error, /paas\/lib\/pack-memory\.js is missing "wave"/);
  assert.match(oneSided.error, /paas\/lib\/pack-memory\.js is missing "change"/);
  assert.doesNotMatch(oneSided.error, /fd-memory\/src\/policy\.ts is missing/, "the side that HAS the key must not be blamed");
});

test("1.2 the repo's own three-way gate is green", (t) => {
  if (!existsSync(join(WORKSPACE, "fd-memory"))) {
    return t.skip("fd-memory sibling not checked out — scripts/check-memory-vocabulary-parity.mjs cannot run");
  }
  if (!python311()) {
    return t.skip("python3 < 3.11 — the gate's python legs cannot run here; the JS halves are asserted below");
  }
  const out = execFileSync(process.execPath, ["scripts/check-memory-vocabulary-parity.mjs"], {
    cwd: PAAS,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.match(out, /three implementations agree|partial check/);
  assert.match(out, /schema\.key_by vocabulary/);
});

test("1.2 the gate's memory-service comparison passes even when python cannot run", (t) => {
  if (!existsSync(join(WORKSPACE, "fd-memory", "dist", "policy.js"))) {
    return t.skip("fd-memory dist not built — the memory-service comparison cannot run");
  }
  // The gate exits non-zero when a python leg cannot load (correctly: a skipped
  // check is not a passed one). What this asserts is the half that CAN run here:
  // fd-memory's compiled vocabulary against the pack face, plus the compiled
  // documents the service round-trips.
  let stdout = "";
  try {
    stdout = execFileSync(process.execPath, ["scripts/check-memory-vocabulary-parity.mjs"], {
      cwd: PAAS,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (e) {
    stdout = String(e.stdout ?? "");
  }
  assert.match(stdout, /ok {3}schema\.key_by vocabulary agrees with the memory service/, stdout);
  assert.match(stdout, /ok {3}compiled documents accepted and unchanged/, stdout);
});

// ── manifest face (task 1.3) ─────────────────────────────────────────────────

const BASE = {
  name: "T",
  skills: [{ name: "s", description: "d", content: "c" }],
  mcpServers: [],
  agents: [],
};
const withMemory = (memory) => ({ ...BASE, memory });

test("1.3 the manifest accepts schema.key_by = wave", () => {
  assert.deepEqual(validatePackManifest(withMemory({ schema: { key_by: "wave" } })), []);
});

test("1.3 the manifest accepts schema.key_by = change", () => {
  assert.deepEqual(validatePackManifest(withMemory({ schema: { key_by: "change" } })), []);
});

test("1.3 an unknown key is refused and the error lists every key", () => {
  const errors = validatePackManifest(withMemory({ schema: { key_by: "sprint" } }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "schema_key_by_invalid");
  for (const key of [...LEGACY_KEYS, ...DEV_KEYS]) {
    assert.match(errors[0].error, new RegExp(`\\b${key}\\b`), `error must name ${key}`);
  }
  assert.doesNotMatch(errors[0].error, /\bsprint\b.*must be one of.*sprint\b/);
});

test("1.3 a pack cannot define its own domain", () => {
  const errors = validatePackManifest(withMemory({ schema: { domain: "tide" } }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "schema_domain_invalid");
  assert.match(errors[0].error, /invest, lex, erp, dev/);
});

test("1.3 a declared domain must agree with the declared key", () => {
  assert.deepEqual(validatePackManifest(withMemory({ schema: { key_by: "wave", domain: "dev" } })), []);
  const errors = validatePackManifest(withMemory({ schema: { key_by: "wave", domain: "lex" } }));
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "schema_domain_mismatch");
  assert.match(errors[0].error, /"wave" belongs to domain "dev"/);
});

test("3.1 (code half) a tide-scoped pack compiles a wave declaration", () => {
  const compiled = compilePackMemoryPolicy({ schema: { key_by: "wave" } }, { packId: "tide-guide" });
  assert.equal(compiled.ok, true, JSON.stringify(compiled.errors ?? []));
  assert.deepEqual(compiled.doc, { key_by: "wave" });

  const refused = compilePackMemoryPolicy({ schema: { key_by: "sprint" } }, { packId: "tide-guide" });
  assert.equal(refused.ok, false);
  assert.equal(refused.errors[0].code, "schema_key_by_invalid");
});
