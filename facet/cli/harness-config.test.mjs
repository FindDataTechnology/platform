// harness-default-resolution: the config store + resolver (pure parts).
// Run: node --test facet/cli/harness-config.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { resolveHarness, knownHarnessNames, loadHarnessConfig, saveHarnessConfig, harnessConfigPath, BUILTIN_HARNESS } from "./harness-config.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const cfg = (over = {}) => ({ default: null, packs: {}, agents: {}, ...over });

test("explicit wins over every config layer", () => {
  const c = cfg({ default: "qwen", packs: { p1: "codex" }, agents: { p1: { a1: "opencode" } } });
  assert.deepEqual(resolveHarness({ packId: "p1", agentId: "a1", explicit: "doubao", config: c }), { name: "doubao", origin: "explicit" });
});

test("agent overrides pack overrides default", () => {
  const c = cfg({ default: "qwen", packs: { p1: "codex" }, agents: { p1: { a1: "opencode" } } });
  assert.deepEqual(resolveHarness({ packId: "p1", agentId: "a1", config: c }), { name: "opencode", origin: "agent" });
  assert.deepEqual(resolveHarness({ packId: "p1", agentId: "a2", config: c }), { name: "codex", origin: "pack" });
  assert.deepEqual(resolveHarness({ packId: "p2", config: c }), { name: "qwen", origin: "default" });
});

test("no config falls back to the builtin (zero regression)", () => {
  assert.deepEqual(resolveHarness({}), { name: BUILTIN_HARNESS, origin: "builtin" });
  assert.equal(BUILTIN_HARNESS, "dsh");
});

test("blank / whitespace values are ignored, not treated as set", () => {
  const c = cfg({ default: "  ", packs: { p1: "" } });
  assert.deepEqual(resolveHarness({ packId: "p1", config: c }), { name: BUILTIN_HARNESS, origin: "builtin" });
});

test("agent layer only applies when both packId and agentId are present", () => {
  const c = cfg({ agents: { p1: { a1: "opencode" } } });
  // agentId given but no packId → cannot key the agent map → builtin
  assert.deepEqual(resolveHarness({ agentId: "a1", config: c }), { name: BUILTIN_HARNESS, origin: "builtin" });
});

test("knownHarnessNames always includes the builtin", () => {
  const s = knownHarnessNames(["claude-code", "doubao"]);
  assert.ok(s.has("dsh"));
  assert.ok(s.has("doubao"));
  assert.equal(s.has("nope"), false);
});

test("store round-trips through disk (0600)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "facet-harnesscfg-"));
  const prev = process.env.FACET_HOME;
  process.env.FACET_HOME = home;
  delete process.env.FACET_HARNESS_CONFIG;
  try {
    assert.deepEqual(loadHarnessConfig(), { default: null, packs: {}, agents: {} }, "missing file = empty config");
    saveHarnessConfig({ default: "doubao", packs: { p: "qwen" }, agents: { p: { a: "codex" } } });
    const loaded = loadHarnessConfig();
    assert.equal(loaded.default, "doubao");
    assert.equal(loaded.packs.p, "qwen");
    assert.equal(loaded.agents.p.a, "codex");
    const mode = fs.statSync(harnessConfigPath()).mode & 0o777;
    assert.equal(mode, 0o600, "config is 0600");
  } finally {
    process.env.FACET_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});
