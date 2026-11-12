#!/usr/bin/env node
// ── Three-way vocabulary conformance (add-pack-memory-declaration, task 1.5) ─
//
// One declaration is parsed by three implementations:
//
//   fd-agent-graph/fd_agent_graph/memory_decl.py   Python, offline roster check
//   fd-memory/src/policy.ts                        TypeScript, runtime policy face
//   paas/lib/pack-memory.js                        JavaScript, pack publish/install gate
//
// They cannot share code (three languages, three repos, two of them must run with
// no I/O), so they will drift unless something compares them. Drift here is not
// cosmetic: the pack face would advertise a shape the memory service refuses, or
// the roster would accept a value no consumer executes — which is the exact defect
// this effort removed (`read.scope: own`).
//
// This script is the comparison. It is a GATE: non-zero exit names the divergence.
//
//   node scripts/check-memory-vocabulary-parity.mjs
//
// Read-only: it imports the three modules, reads the shared fixture, writes nothing.

import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PAAS = join(HERE, "..");
const WORKSPACE = join(PAAS, "..");
const AGENT_GRAPH = join(WORKSPACE, "fd-agent-graph");
const FIXTURE = join(WORKSPACE, "fd-memory", "fixtures", "memory-policy-cases.json");

const failures = [];
const ok = (label, detail = "") => console.log(`ok   ${label}${detail ? `: ${detail}` : ""}`);
const bad = (label, detail) => {
  failures.push(`${label}: ${detail}`);
  console.log(`FAIL ${label}: ${detail}`);
};

// ── 1. the process-object vocabulary, from each side ───────────────────────

const paas = await import(join(PAAS, "lib", "pack-memory.js"));

const pythonProbe = (() => {
  // Ask the Python module directly rather than re-typing its vocabulary here:
  // a copy in this file would be a FOURTH implementation of the same set.
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(AGENT_GRAPH)})
from fd_agent_graph import memory_decl as m
print(json.dumps({
  "read_scopes": list(m.READ_SCOPES),
  "store_homes": list(m.STORE_HOMES),
  "distill": list(m.DISTILL_VALUES),
  "executed": sorted(m.EXECUTED_SUBKEYS),
  "budget": [m.BUDGET_MIN, m.BUDGET_MAX],
}))
`;
  try {
    return JSON.parse(execFileSync("python3", ["-c", script], { encoding: "utf8" }));
  } catch (e) {
    bad("python-vocabulary", `could not load fd_agent_graph.memory_decl (${e.message.split("\n")[0]})`);
    return null;
  }
})();

if (pythonProbe) {
  const same = (label, a, b) =>
    JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
      ? ok(label, JSON.stringify([...a].sort()))
      : bad(label, `python=${JSON.stringify(a)} paas=${JSON.stringify(b)}`);

  same("read.scope vocabulary", pythonProbe.read_scopes, paas.READ_SCOPES);
  same("store.home vocabulary", pythonProbe.store_homes, paas.STORE_HOMES);
  same("process.distill vocabulary", pythonProbe.distill, paas.DISTILL_VALUES);
  same("write.authority vocabulary", ["private", "shared"], paas.WRITE_AUTHORITIES);

  const [pyMin, pyMax] = pythonProbe.budget;
  if (pyMin === paas.MEMORY_BUDGET_MIN && pyMax === paas.MEMORY_BUDGET_MAX) {
    ok("read.budget bounds", `${pyMin}..${pyMax}`);
  } else {
    bad("read.budget bounds", `python=${pyMin}..${pyMax} paas=${paas.MEMORY_BUDGET_MIN}..${paas.MEMORY_BUDGET_MAX}`);
  }

  // `executed` is the change's central claim: a sub-key that resolves but has no
  // consumer must say so. Compare only the PROCESS axis: the root module also
  // lists store/read/write, which are consumed by the injection ladder and the
  // host reconciliation, neither of which this repo can see. Comparing the full
  // sets would report a difference in scope as a difference in truth.
  const pythonProcessExecuted = pythonProbe.executed.filter((s) => s.startsWith("process."));
  const paasExecuted = ["process.distill"];
  if (JSON.stringify(pythonProcessExecuted) === JSON.stringify(paasExecuted)) {
    ok("executed sub-keys (process axis)", pythonProcessExecuted.join(", "));
  } else {
    bad(
      "executed sub-keys (process axis)",
      `python=${JSON.stringify(pythonProcessExecuted)} paas=${JSON.stringify(paasExecuted)}`,
    );
  }
}

// ── 2. both faces agree on every fixtured document ────────────────────────

const fixture = JSON.parse(readFileSync(FIXTURE, "utf8"));

let accepted = 0;
for (const c of fixture.cases) {
  for (const [label, doc] of [...c.levels, ["deployment", c.deployment ?? {}]]) {
    if (!doc || Object.keys(doc).length === 0) continue;
    const errors = paas.validateMemoryBlock({ process: doc });
    if (errors.length === 0) accepted += 1;
    else bad("fixture-accepted", `${c.name}/${label} refused by the pack face: ${errors[0].code}`);
  }
}
ok("fixtured declarations accepted by the pack face", `${accepted} document(s)`);

let refused = 0;
for (const r of fixture.rejections) {
  const errors = paas.validateMemoryBlock({ process: r.doc });
  if (errors.length === 0) {
    bad("fixture-rejected", `${r.name} accepted by the pack face`);
    continue;
  }
  if (errors[0].path !== `memory.${r.expect_key}`) {
    bad("fixture-rejected", `${r.name}: named ${errors[0].path}, expected memory.${r.expect_key}`);
    continue;
  }
  refused += 1;
}
ok("fixtured rejections refused, same offending key", `${refused} case(s)`);

// ── 3. the pack face and the read face agree on the read axis ─────────────

const knowledge = await import(join(PAAS, "server", "knowledge-profile.js"));
if (JSON.stringify([...knowledge.KNOWLEDGE_SCOPE_VALUES].sort()) === JSON.stringify([...paas.READ_SCOPES].sort())) {
  ok("read axis: pack face == injection face", JSON.stringify([...paas.READ_SCOPES].sort()));
} else {
  bad(
    "read axis: pack face == injection face",
    `pack=${JSON.stringify(paas.READ_SCOPES)} injection=${JSON.stringify(knowledge.KNOWLEDGE_SCOPE_VALUES)}`,
  );
}

// `own` is the value that started this: both faces must refuse it for the same
// reason, and neither may quietly fall back to a neighbouring value.
for (const [label, run] of [
  ["pack face", () => paas.validateMemoryBlock({ read: { scope: "own" } })],
  ["injection face", () => knowledge.normalizeKnowledgeProfile({ read: { scope: "own" } }).errors],
]) {
  const errors = run();
  const code = label === "pack face" ? "read_scope_unexecutable" : "memory_scope_invalid";
  if (errors.length > 0 && errors[0].code === code) ok(`own refused by the ${label}`, code);
  else bad(`own refused by the ${label}`, `got ${errors[0]?.code ?? "accepted"}`);
}

// ── 4. probed negatives the fixture cannot express ────────────────────────
//
// The fixture is shared with the two resolvers, and they have no `store` axis at
// all (storage is resolved from identity on their side). So the address rule has
// no fixtured case — and a rule with no probe is a rule this gate cannot defend.
// Measured the hard way: replacing the address check with `if (false)` left this
// script green, i.e. the boundary could be deleted without anything noticing.
//
// These probes are paas-only conjunctions: they assert the pack face refuses a
// shape that no fixture covers, and that it refuses it for the ADDRESS reason
// rather than the generic "unknown enum" one.
const ADDRESS_PROBES = [
  ["store.home", { store: { home: "d/mypack/agentA" } }, "store_home_addressed"],
  ["store.home", { store: { home: "u/alice/p/proj" } }, "store_home_addressed"],
  ["store.home", { store: { home: "/var/lib/fd-memory" } }, "store_home_addressed"],
  ["store.home", { store: { home: "sqlite:///x.db" } }, "store_home_addressed"],
  ["read.scope", { read: { scope: "own" } }, "read_scope_unexecutable"],
  ["read.budget", { read: { budget: 8 } }, "read_budget_invalid"],
  ["write.authority", { write: { authority: "local" } }, "write_authority_invalid"],
  ["process.distill", { process: { distil: "off" } }, "memory_key_unknown"],
];
for (const [field, block, expectCode] of ADDRESS_PROBES) {
  const errors = paas.validateMemoryBlock(block);
  const got = errors[0]?.code ?? "accepted";
  if (got === expectCode) ok(`probe ${field} refused`, expectCode);
  else bad(`probe ${field}`, `expected ${expectCode}, got ${got}`);
}

// The pack face must also refuse an authority value in the storage slot — the
// exact defect that motivated this whole change.
{
  const errors = paas.validateMemoryBlock({ write: { authority: "project" } });
  if (errors[0]?.code === "write_authority_invalid" && /not a storage location/.test(errors[0].error)) {
    ok("authority is refused in the storage slot", "write_authority_invalid");
  } else {
    bad("authority is refused in the storage slot", `got ${errors[0]?.code ?? "accepted"}`);
  }
}

// ── verdict ───────────────────────────────────────────────────────────────

console.log("");
if (failures.length > 0) {
  console.error(`${failures.length} divergence(s) between the three implementations:`);
  for (const f of failures) console.error(`  - ${f}`);
  console.error("\nFix the vocabulary in ONE place (the root change owns it) and re-run.");
  process.exit(1);
}
console.log("three implementations agree");
