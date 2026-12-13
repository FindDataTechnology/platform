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
    assert.deepEqual(loadHarnessConfig(), { default: null, packs: {}, agents: {}, models: {}, priority: [], limits: {}, subagents: "prefer", rolePrefs: {} }, "missing file = empty config (preference plane defaults empty)");
    saveHarnessConfig({ default: "doubao", packs: { p: "qwen" }, agents: { p: { a: "codex" } }, rolePrefs: { planner: { harness: "codex", model: "smart" } } });
    const loaded = loadHarnessConfig();
    assert.equal(loaded.default, "doubao");
    assert.equal(loaded.packs.p, "qwen");
    assert.equal(loaded.agents.p.a, "codex");
    assert.deepEqual(loaded.rolePrefs.planner, { harness: "codex", model: "smart" }, "岗位偏好 round-trips");
    const mode = fs.statSync(harnessConfigPath()).mode & 0o777;
    assert.equal(mode, 0o600, "config is 0600");
  } finally {
    process.env.FACET_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// ── ACP preference plane (user 2026-12-10) ─────────────────────────────────
import { resolveHarnessModel, resolvePreferredHarness, harnessLimitFor } from "./harness-config.mjs";

test("per-harness model: explicit > config.models > harness default", () => {
  const config = { models: { claude: "deepseek-flash", doubao: "deepseek-v4.1-flash" } };
  assert.deepEqual(resolveHarnessModel({ name: "claude", config }), { model: "deepseek-flash", origin: "config.models.claude" });
  assert.deepEqual(resolveHarnessModel({ name: "claude", explicit: "my-model", config }), { model: "my-model", origin: "explicit" });
  assert.deepEqual(resolveHarnessModel({ name: "qwen", config }), { model: null, origin: "harness-default" });
});

test("priority: first priority harness that is actually available wins; none → null", () => {
  assert.equal(resolvePreferredHarness({ priority: ["doubao", "claude"], available: ["claude"] }), "claude");
  assert.equal(resolvePreferredHarness({ priority: ["doubao", "claude"], available: ["doubao", "claude"] }), "doubao");
  assert.equal(resolvePreferredHarness({ priority: ["doubao"], available: [] }), null);
});

test("limits: per-harness + total from config; absent = Infinity (old behaviour)", () => {
  const config = { limits: { perHarness: { doubao: 7, claude: 5 }, total: 11 } };
  // perHarnessPerHour: null = 未配置按小时上限（显式区别于键不存在——老配置读出来也要有这一键）
  assert.deepEqual(harnessLimitFor({ name: "doubao", config }), { perHarness: 7, total: 11, perHarnessPerHour: null });
  assert.deepEqual(harnessLimitFor({ name: "claude", config }), { perHarness: 5, total: 11, perHarnessPerHour: null });
  assert.deepEqual(harnessLimitFor({ name: "qwen", config }), { perHarness: Infinity, total: 11, perHarnessPerHour: null });
  assert.deepEqual(harnessLimitFor({ name: "doubao", config: null }), { perHarness: Infinity, total: Infinity, perHarnessPerHour: null });
});

test("config round-trip preserves models/priority/limits; old file without them stays same", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-"));
  const prev = process.env.FACET_HARNESS_CONFIG;
  process.env.FACET_HARNESS_CONFIG = path.join(dir, "harness.json");
  try {
    const { saveHarnessConfig, loadHarnessConfig } = await import("./harness-config.mjs");
    saveHarnessConfig({ default: null, packs: {}, agents: {}, models: { doubao: "m1" }, priority: ["doubao", "claude"], limits: { perHarness: { doubao: 7 }, total: 11 } });
    const c = loadHarnessConfig();
    assert.equal(c.models.doubao, "m1");
    assert.deepEqual(c.priority, ["doubao", "claude"]);
    assert.equal(c.limits.total, 11);
    // a legacy file (no new sections) loads with empty defaults, no throw
    fs.writeFileSync(process.env.FACET_HARNESS_CONFIG, JSON.stringify({ schema: "facet-harness-config/v1", default: "claude", packs: {}, agents: {} }));
    const legacy = loadHarnessConfig();
    assert.deepEqual(legacy.models, {});
    assert.deepEqual(legacy.priority, []);
    assert.deepEqual(legacy.limits, {});
  } finally {
    if (prev === undefined) delete process.env.FACET_HARNESS_CONFIG; else process.env.FACET_HARNESS_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("subagents preference: default prefer, max/off round-trip, invalid falls back", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-sub-"));
  const file = path.join(dir, "h.json");
  process.env.FACET_HARNESS_CONFIG = file;
  try {
    assert.equal(loadHarnessConfig().subagents, "prefer", "absent = prefer (historical default)");
    saveHarnessConfig({ ...loadHarnessConfig(), subagents: "max" });
    assert.equal(loadHarnessConfig().subagents, "max");
    saveHarnessConfig({ ...loadHarnessConfig(), subagents: "off" });
    assert.equal(loadHarnessConfig().subagents, "off");
    // "prefer" is the default so it does not get written (byte-identical saves)
    saveHarnessConfig({ ...loadHarnessConfig(), subagents: "prefer" });
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).subagents, undefined);
    fs.writeFileSync(file, JSON.stringify({ schema: "facet-harness-config/v1", subagents: "bogus" }));
    assert.equal(loadHarnessConfig().subagents, "prefer", "invalid stored value falls back");
  } finally {
    delete process.env.FACET_HARNESS_CONFIG;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
