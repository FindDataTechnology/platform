// harness-catalog —— 单一 harness 注册表的不变量红绿对照
// (openspec: unify-harness-capability-domain, spec harness-catalog)
//
// Run: node --test lib/harness-catalog.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const {
  HARNESS_CATALOG,
  canonicalHarnessId,
  getHarness,
  harnessesWithFacet,
  installHarnessIds,
  executeHarnessIds,
  EXECUTE_ADAPTERS,
  flotillaProfileOf,
  flotillaTarget,
  preferredExecuteHarness,
  validateHarnessCatalog,
  ADVISORY_CAPABILITIES,
  CAPABILITY_CONSUMERS,
  runtimeKnobsFor,
} = await import("./harness-catalog.js");

test("catalog satisfies its own invariants", () => {
  assert.deepEqual(validateHarnessCatalog(), []);
});

test("every record has at least one facet", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    assert.ok(h.install || h.execute, `${h.id} has neither facet`);
  }
});

test("install ids are exactly the harnesses that declare an install facet", () => {
  const ids = installHarnessIds();
  const declared = HARNESS_CATALOG.harnesses.filter((h) => h.install).map((h) => h.id);
  assert.deepEqual(ids.sort(), declared.sort(), "installHarnessIds() must mirror the records that declare install");
  assert.ok(ids.includes("claude-code"));
  assert.ok(ids.includes("trae"));
  // kimi is execute-only for now (D4 downgrade): its install face was only
  // readable from public docs, with no local CLI writer or rig turn, so no
  // install facet is declared. It must NOT appear in the install set.
  assert.ok(!ids.includes("kimi"), "kimi stays install-unverified and out of the install set");
  assert.ok(!ids.includes("dsh"), "dsh is execute-only");
});

test("execute ids mirror the records that declare an execute facet", () => {
  const ids = executeHarnessIds();
  const declared = HARNESS_CATALOG.harnesses.filter((h) => h.execute).map((h) => h.id);
  assert.deepEqual(ids.sort(), declared.sort(), "executeHarnessIds() must mirror the records that declare execute");
  // The three long-standing execution harnesses stay present.
  for (const id of ["claude-code", "cursor", "dsh"]) assert.ok(ids.includes(id), `${id} must remain hostable`);
  assert.ok(harnessesWithFacet("execute").every((h) => EXECUTE_ADAPTERS.includes(h.execute.adapter)));
});

test("flotilla is the session layer's one execute face, with a pinned acpx and a closed profile set", () => {
  const rec = getHarness("flotilla");
  assert.ok(rec?.execute, "flotilla must carry an execute facet");
  assert.equal(rec.execute.adapter, "flotilla");
  assert.equal(rec.execute.acpxVersion, "0.23.0");
  assert.ok(rec.execute.profiles.includes("doubao"), "the doubao extension is routable");
  // `flotilla:<profile>` is a ROUTE: the suffix resolves to the profile's own
  // record, so hosting/verification checks and the catalog cannot disagree.
  assert.equal(canonicalHarnessId("flotilla"), "flotilla");
  assert.equal(canonicalHarnessId("flotilla:doubao"), "doubao");
  assert.equal(canonicalHarnessId("flotilla:claude-code"), "claude-code");
  assert.deepEqual(flotillaTarget("flotilla:doubao"), { layer: "flotilla", profile: "doubao", harnessId: "doubao" });
  assert.equal(flotillaProfileOf("claude-code"), null);
  assert.equal(preferredExecuteHarness(), "flotilla");
  // Every legacy ACP execute record names the layer that replaces it — the
  // migration is recorded in the catalog, not only in a proposal.
  for (const h of harnessesWithFacet("execute")) {
    if (h.execute.adapter === "acp") assert.equal(h.execute.replacedBy, "flotilla", `${h.id} must name its replacement`);
  }
  // And the facet's own contract is enforced, not just documented.
  const broken = { harnesses: [{ id: "flotilla", execute: { adapter: "flotilla", layout: "instructions-file", names: ["flotilla"], acpxVersion: "^0.23.0", profiles: [] } }] };
  const errors = validateHarnessCatalog(broken);
  assert.ok(errors.some((e) => /acpxVersion/.test(e)));
  assert.ok(errors.some((e) => /profiles/.test(e)));
});

test("aliases and runner names resolve to the canonical id", () => {
  assert.equal(canonicalHarnessId("acp-claude-code"), "claude-code");
  assert.equal(canonicalHarnessId("claude-code"), "claude-code");
  assert.equal(canonicalHarnessId("dsh"), "dsh");
  assert.equal(canonicalHarnessId("does-not-exist"), null);
  assert.equal(getHarness("acp-claude-code").id, "claude-code");
});

test("a GUI-only install target is not an execution harness", () => {
  // zcode still has no execute facet (its ACP adapter is a community MVP, not
  // yet registered). qoder now DOES declare `qoder --acp` (official directory),
  // so it is no longer the example here.
  for (const id of ["zcode", "trae"]) {
    assert.equal(getHarness(id).execute, null, `${id} must not claim an execute facet`);
  }
});

test("every execute.capabilities key is advisory or has a consumer", () => {
  const registered = new Set([...ADVISORY_CAPABILITIES, ...CAPABILITY_CONSUMERS]);
  for (const h of HARNESS_CATALOG.harnesses) {
    for (const key of Object.keys(h.execute?.capabilities ?? {})) {
      assert.ok(registered.has(key), `capability '${key}' (${h.id}) is neither consumed nor registered advisory`);
    }
  }
  // Red control: a new key not in either set must be rejected by the same check.
  const unknown = "someNewFlag";
  assert.equal(registered.has(unknown), false, "an unregistered capability key must not pass the guard");
});

// ── acp-harness-execute-rollout 1.4: execute-facet invariants ────────────────
// An execute facet is a deployment promise: the runner needs a channel (adapter),
// a materialization family (layout), and at least one name it can point at. A
// half-declared execute facet would pass the deploy gate and then serve bare.

test("every execute facet is complete: adapter + layout + names", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    if (!h.execute) continue;
    assert.ok(typeof h.execute.adapter === "string" && h.execute.adapter, `${h.id}.execute.adapter is required`);
    assert.ok(typeof h.execute.layout === "string" && h.execute.layout, `${h.id}.execute.layout is required`);
    assert.ok(Array.isArray(h.execute.names) && h.execute.names.length > 0, `${h.id}.execute.names must be a non-empty array`);
    for (const n of h.execute.names) assert.ok(typeof n === "string" && n, `${h.id}.execute.names entries must be non-empty strings`);
  }
});

test("every execute.names entry resolves back to its own harness id", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    for (const n of h.execute?.names ?? []) {
      assert.equal(canonicalHarnessId(n), h.id, `runner name '${n}' must resolve to '${h.id}'`);
    }
  }
});

test("dsh declares all four runtime knobs; third-party harnesses declare only mcpStartup", () => {
  assert.deepEqual(runtimeKnobsFor("dsh"), ["composition", "toolFace", "mcpStartup", "subagents"]);
  for (const id of ["claude-code", "codex", "gemini-cli", "qwen", "opencode", "qoder", "pi", "hermes", "kimi", "cursor"]) {
    assert.deepEqual(runtimeKnobsFor(id), ["mcpStartup"], `${id} must carry only the mcpStartup knob`);
  }
});

test("runtimeKnobs validation: absent key reads as empty array; a misspelled knob is refused", () => {
  // An old record without the key must still validate (absence = unsupported).
  const legacy = { id: "legacy", execute: { adapter: "acp", layout: "x", names: ["legacy"] } };
  assert.deepEqual(validateHarnessCatalog({ harnesses: [legacy] }), []);
  assert.deepEqual(runtimeKnobsFor(legacy), []);

  // A non-array value and an out-of-vocabulary knob are each named.
  const badShape = { id: "bad-shape", execute: { adapter: "acp", layout: "x", names: ["b"], runtimeKnobs: "nope" } };
  assert.ok(validateHarnessCatalog({ harnesses: [badShape] }).some((p) => /runtimeKnobs must be an array/.test(p)));

  const badKnob = { id: "bad-knob", execute: { adapter: "acp", layout: "x", names: ["b"], runtimeKnobs: ["shellAccess"] } };
  const problems = validateHarnessCatalog({ harnesses: [badKnob] });
  assert.ok(problems.some((p) => /unknown knob 'shellAccess'/.test(p)));
});

test("verified.execute=full requires real-turn evidence, never a launch signal", () => {
  for (const h of HARNESS_CATALOG.harnesses) {
    const v = h.verified ?? {};
    if (v.execute == null) continue;
    assert.ok(typeof v.at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.at), `${h.id}: verified.at must be YYYY-MM-DD`);
    assert.ok(typeof v.evidence === "string" && v.evidence.trim().length > 0, `${h.id}: verified.evidence must be non-empty`);
    // A launcher/handshake claim is not a turn: the evidence must mention a
    // real turn and a double reading (双读数) — the discipline every ACP harness
    // so far followed (claude-code, pi, codex).
    assert.match(v.evidence, /turn|双读数|direct=/, `${h.id}: verified.execute evidence must describe a real turn`);
  }
});

test("every execute.layout belongs to a materializer-implemented layout family", async () => {
  // Third piece of the hosted gate (acp-harness-execute-rollout 3.3): the
  // materializer must have an implementation for the declared layout. A
  // catalog record pointing at an unknown layout would pass the allowlist
  // gate and then serve bare.
  const { layoutIsImplemented } = await import("../agent-runner/harness/registry.js");
  for (const h of HARNESS_CATALOG.harnesses) {
    if (!h.execute) continue;
    assert.ok(
      layoutIsImplemented(h.execute.layout),
      `${h.id}: layout '${h.execute.layout}' has no materializer implementation`,
    );
  }
});

test("ACP entrypoints that need a subcommand declare acpArgs and spawn passes them through", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const rec = getHarness("opencode");
  assert.equal(rec.execute.adapter, "acp");
  assert.deepEqual(rec.execute.acpArgs, ["acp"], "opencode must launch its ACP subcommand, not the default TUI");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-opencode-bin-"));
  const bin = path.join(dir, "opencode");
  fs.writeFileSync(bin, "#!/bin/sh\nexit 0\n");
  fs.chmodSync(bin, 0o755);
  const prevPath = process.env.PATH;
  process.env.PATH = `${dir}:${prevPath ?? ""}`;
  try {
    const { localAcpSpawnSpec } = await import("../server/acp-local-harnesses.js");
    const spec = localAcpSpawnSpec("opencode", { cwd: dir });
    assert.ok(spec, "installed opencode must resolve a spawn spec");
    assert.equal(spec.command, bin);
    assert.deepEqual(spec.args.slice(0, 1), ["acp"]);
  } finally {
    process.env.PATH = prevPath;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("mergeHarnessEnv drops missing host-specific acpEnv paths and lets process env win", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { mergeHarnessEnv } = await import("../server/acp-local-harnesses.js");
  const row = {
    execute: {
      acpEnv: { CLAUDE_CODE_EXECUTABLE: "/definitely/missing/claude", SOME_FLAG: "1" },
    },
  };
  const env = mergeHarnessEnv(row, { PATH: "/usr/bin" });
  assert.equal(env.CLAUDE_CODE_EXECUTABLE, undefined, "non-existent absolute path must be dropped");
  assert.equal(env.SOME_FLAG, "1", "non-path catalog env still applies");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-harness-env-"));
  try {
    const existing = path.join(dir, "claude");
    fs.writeFileSync(existing, "#!/bin/sh\nexit 0\n");
    const rowWithExisting = { execute: { acpEnv: { CLAUDE_CODE_EXECUTABLE: existing } } };
    assert.equal(mergeHarnessEnv(rowWithExisting, {}).CLAUDE_CODE_EXECUTABLE, existing);
    assert.equal(
      mergeHarnessEnv(rowWithExisting, { CLAUDE_CODE_EXECUTABLE: "/custom/claude" }).CLAUDE_CODE_EXECUTABLE,
      "/custom/claude",
      "explicit process env must win over the catalog default",
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
