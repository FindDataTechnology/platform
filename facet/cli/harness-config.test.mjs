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
    assert.deepEqual(loadHarnessConfig(), { default: null, packs: {}, agents: {}, models: {}, priority: [], disabledHarnesses: [], limits: {}, subagents: "prefer", rolePrefs: {} }, "missing file = empty config (preference plane defaults empty)");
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
import { resolveHarnessModel, resolvePreferredHarness, harnessLimitFor, packLimitFor, auditPackQuotas, validateHarnessPrefs, LIMIT_KEYS, harnessPoolFor } from "./harness-config.mjs";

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
  assert.deepEqual(harnessLimitFor({ name: "doubao", config }), { perHarness: 7, total: 11, perHarnessPerHour: null, packLimit: Infinity });
  assert.deepEqual(harnessLimitFor({ name: "claude", config }), { perHarness: 5, total: 11, perHarnessPerHour: null, packLimit: Infinity });
  assert.deepEqual(harnessLimitFor({ name: "qwen", config }), { perHarness: Infinity, total: 11, perHarnessPerHour: null, packLimit: Infinity });
  assert.deepEqual(harnessLimitFor({ name: "doubao", config: null }), { perHarness: Infinity, total: Infinity, perHarnessPerHour: null, packLimit: Infinity });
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

test("disabledHarnesses: save round-trips and validator preserves/dedupes names", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-disabled-"));
  const prev = process.env.FACET_HARNESS_CONFIG;
  process.env.FACET_HARNESS_CONFIG = path.join(dir, "harness.json");
  try {
    saveHarnessConfig({ ...loadHarnessConfig(), priority: ["doubao-acp", "codex-acp", "claude-acp"], disabledHarnesses: ["doubao-cdp"] });
    assert.deepEqual(loadHarnessConfig().disabledHarnesses, ["doubao-cdp"]);
    const v = validateHarnessPrefs({ disabledHarnesses: ["doubao-cdp", "doubao-cdp"] });
    assert.deepEqual(v.value.disabledHarnesses, ["doubao-cdp"]);
    assert.equal(validateHarnessPrefs({ disabledHarnesses: "doubao-cdp" }).ok, false);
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

// ── Per-pack slot quotas (facet-slot-policy-by-pack 1.2) ────────────────────
// 配置面判据：limits.perPack 的读/写/校验（非负整数、未知 key 不静默吞）；
// 超配（ΣperPack > total）拒绝落盘——与 permits 同风格：判定是纯函数给具名
// code（validateSegmentPermits 的 SEGMENT_PERMITS_OVER_MAX_LIVE 同形），写面
// 拿这个 code 拒。份额只是 total 的切分，不是新的物理上限。

test("packLimitFor: configured pack answers its share; absent pack is unlimited, not 0", () => {
  const config = { limits: { total: 11, perPack: { tide: 2 } } };
  assert.equal(packLimitFor({ pack: "tide", config }), 2);
  assert.equal(packLimitFor({ pack: "other", config }), Infinity, "未配置的 pack = 不限制（不是 0）");
  assert.equal(packLimitFor({ pack: "tide" }), Infinity, "无 config = 老行为");
  assert.equal(packLimitFor({ pack: "tide", config: { limits: {} } }), Infinity);
  assert.equal(packLimitFor({ pack: "  ", config }), Infinity, "空白 pack 标签 = 未归属，不查表");
});

test("pack quota 0 is a real value (pack gets no slot), not 'unset'", () => {
  assert.equal(packLimitFor({ pack: "tide", config: { limits: { perPack: { tide: 0 } } } }), 0);
  assert.equal(auditPackQuotas({ config: { limits: { total: 11, perPack: { tide: 0 } } } }).ok, true, "0 是合法份额");
});

test("harnessLimitFor stacks the pack query on unchanged harness ceilings", () => {
  const config = { limits: { perHarness: { doubao: 7 }, total: 11, perPack: { tide: 2 } } };
  assert.deepEqual(harnessLimitFor({ name: "doubao", pack: "tide", config }),
    { perHarness: 7, total: 11, perHarnessPerHour: null, packLimit: 2 }, "harness 级配额原样 + pack 维");
  // pack 查询不改变 harness 级：同一 pack 在别的 harness 上仍是 harness 自己的数
  assert.deepEqual(harnessLimitFor({ name: "claude", pack: "tide", config }),
    { perHarness: Infinity, total: 11, perHarnessPerHour: null, packLimit: 2 });
  assert.equal(harnessLimitFor({ name: "doubao", config }).packLimit, Infinity, "不传 pack ⇒ 无 pack 上限");
});

test("auditPackQuotas: over-allocation is named, never truncated silently (permits style)", () => {
  const over = auditPackQuotas({ config: { limits: { total: 3, perPack: { tide: 2, other: 2 } } } });
  assert.equal(over.ok, false);
  assert.equal(over.code, "PACK_QUOTA_OVER_TOTAL");
  assert.equal(over.sum, 4);
  assert.equal(over.total, 3);
  // 恰好用满不是超配
  assert.equal(auditPackQuotas({ config: { limits: { total: 4, perPack: { tide: 2, other: 2 } } } }).ok, true);
  // total 未声明 = 不封顶，Σ 再大也没有「超出」可言（仍可被 total 之外的物理上限管）
  assert.equal(auditPackQuotas({ config: { limits: { perPack: { tide: 9 } } } }).ok, true);
  // 未配置 perPack = 空份额，老配置 ok（单 pack 不回归）
  const none = auditPackQuotas({ config: { limits: { total: 2 } } });
  assert.equal(none.ok, true);
  assert.equal(none.sum, 0);
  assert.deepEqual(none.perPack, {});
  assert.equal(auditPackQuotas({ config: null }).ok, true);
});

test("auditPackQuotas: a non-integer / negative share is named, not read as unlimited", () => {
  for (const bad of [-1, 1.5, "abc", Number.NaN]) {
    const v = auditPackQuotas({ config: { limits: { total: 9, perPack: { tide: bad } } } });
    assert.equal(v.ok, false, `${JSON.stringify(bad)} 必须被点名`);
    assert.equal(v.code, "PACK_QUOTA_INVALID");
    assert.equal(v.invalid.length, 1);
    assert.equal(v.invalid[0].pack, "tide");
    // 读面 fail-open（不许在 admit 路径上炸），判定面点名——分工写死在这里
    assert.equal(packLimitFor({ pack: "tide", config: { limits: { perPack: { tide: bad } } } }), Infinity);
  }
});

test("validateHarnessPrefs: limits.perPack is validated (non-negative integers) and round-trips", () => {
  const ok = validateHarnessPrefs({ limits: { total: 11, perPack: { tide: 2, "data-lake": 0 } } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.limits, { total: 11, perPack: { tide: 2, "data-lake": 0 } });
  // 数字串照 posInt 的口径收（dashboard 表单常来字符串），但负数/小数/非数不许进
  assert.deepEqual(validateHarnessPrefs({ limits: { perPack: { tide: "3" } } }).value.limits, { perPack: { tide: 3 } });
  for (const bad of [-1, 1.5, "abc", null]) {
    const v = validateHarnessPrefs({ limits: { perPack: { tide: bad } } });
    assert.equal(v.ok, false, `perPack.tide=${JSON.stringify(bad)} 必须被拒`);
    assert.match(v.error, /limits\.perPack\.tide/);
  }
  assert.equal(validateHarnessPrefs({ limits: { perPack: [] } }).ok, false, "perPack 是 {pack:N} 对象，不是数组");
  assert.equal(validateHarnessPrefs({ limits: { perPack: { "  ": 2 } } }).ok, false, "空白 pack id 不是合法键");
});

test("validateHarnessPrefs: an unknown limits key is refused, never silently dropped", () => {
  // 拼错一个字母就静默丢掉 = 用户以为配了、其实没有。这是 permits 同款 fail-fast 的理由。
  const typo = validateHarnessPrefs({ limits: { total: 4, perPac: { tide: 2 } } });
  assert.equal(typo.ok, false);
  assert.match(typo.error, /perPac/);
  assert.deepEqual([...LIMIT_KEYS].sort(), ["perHarness", "perHarnessPerHour", "perHarnessPools", "perPack", "total"]);
  // 读面也点得出这个拼错的键（保留在磁盘上、不被解释，但不装作没有）
  assert.deepEqual(auditPackQuotas({ config: { limits: { total: 4, perPac: { tide: 2 } } } }).unknownKeys, ["perPac"]);
  // perHarnessPerHour 是既有读面（harnessLimitFor 读它）而写面原来静默吞掉它——
  // 收紧未知键时不能把这一条误杀：它必须收进来并落盘。
  const hourly = validateHarnessPrefs({ limits: { perHarnessPerHour: { doubao: 30 } } });
  assert.equal(hourly.ok, true);
  assert.deepEqual(hourly.value.limits, { perHarnessPerHour: { doubao: 30 } });
  assert.equal(validateHarnessPrefs({ limits: { perHarnessPerHour: { doubao: "unlimited" } } }).value.limits.perHarnessPerHour.doubao, "unlimited");
  assert.equal(validateHarnessPrefs({ limits: { perHarnessPerHour: { doubao: "bogus" } } }).ok, false);
});

test("validateHarnessPrefs: perHarnessPools round-trips and rejects malformed pools", () => {
  const ok = validateHarnessPrefs({
    limits: { perHarnessPools: { "big-card-fallback": { members: ["codex-acp", "claude-acp", "codex-acp"], maxLive: 8 } } },
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value.limits.perHarnessPools["big-card-fallback"], {
    members: ["codex-acp", "claude-acp"],
    maxLive: 8,
  });
  assert.deepEqual(
    harnessPoolFor({ id: "big-card-fallback", config: { limits: ok.value.limits } }),
    { id: "big-card-fallback", members: ["codex-acp", "claude-acp"], maxLive: 8 },
  );
  assert.equal(harnessPoolFor({ id: "missing", config: { limits: ok.value.limits } }), null);
  assert.equal(validateHarnessPrefs({ limits: { perHarnessPools: [] } }).ok, false);
  assert.equal(validateHarnessPrefs({ limits: { perHarnessPools: { p: { members: [], maxLive: 8 } } } }).ok, false);
  assert.equal(validateHarnessPrefs({ limits: { perHarnessPools: { p: { members: ["codex-acp"], maxLive: 0 } } } }).ok, false);
  assert.equal(validateHarnessPrefs({ limits: { perHarnessPools: { p: { members: ["codex-acp"], maxLive: 8, extra: 1 } } } }).ok, false);
});

test("validateHarnessPrefs: an over-allocated patch is refused with the same named code", () => {
  const v = validateHarnessPrefs({ limits: { total: 3, perPack: { tide: 2, other: 2 } } });
  assert.equal(v.ok, false);
  assert.equal(v.code, "PACK_QUOTA_OVER_TOTAL");
  assert.match(v.error, /4/);
});

test("saveHarnessConfig: perPack round-trips to disk; over-allocation is refused before the file is touched", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-pack-"));
  const prev = process.env.FACET_HARNESS_CONFIG;
  process.env.FACET_HARNESS_CONFIG = path.join(dir, "harness.json");
  try {
    saveHarnessConfig({ default: null, packs: {}, agents: {}, limits: { total: 11, perHarness: { doubao: 7 }, perPack: { tide: 2 } } });
    const back = loadHarnessConfig();
    assert.deepEqual(back.limits, { total: 11, perHarness: { doubao: 7 }, perPack: { tide: 2 } }, "perPack 落盘读得回");
    assert.equal(packLimitFor({ pack: "tide", config: back }), 2);
    assert.equal(harnessLimitFor({ name: "doubao", pack: "tide", config: back }).packLimit, 2, "磁盘出来的 config 直接喂读面");

    const before = fs.readFileSync(process.env.FACET_HARNESS_CONFIG, "utf8");
    assert.throws(
      () => saveHarnessConfig({ ...back, limits: { total: 3, perPack: { tide: 2, other: 2 } } }),
      /PACK_QUOTA_OVER_TOTAL/,
      "超配必须拒写，且 code 可读",
    );
    assert.equal(fs.readFileSync(process.env.FACET_HARNESS_CONFIG, "utf8"), before, "拒写之后文件没被改");
  } finally {
    if (prev === undefined) delete process.env.FACET_HARNESS_CONFIG; else process.env.FACET_HARNESS_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("without perPack the file keeps its old shape (no new key, single-pack byte-equivalent)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hc-nopack-"));
  const prev = process.env.FACET_HARNESS_CONFIG;
  process.env.FACET_HARNESS_CONFIG = path.join(dir, "harness.json");
  try {
    saveHarnessConfig({ default: "doubao", packs: {}, agents: {}, limits: { total: 11 } });
    const raw = JSON.parse(fs.readFileSync(process.env.FACET_HARNESS_CONFIG, "utf8"));
    assert.deepEqual(raw.limits, { total: 11 });
    assert.equal(raw.limits.perPack, undefined, "未配 perPack 就不写这一键");
    assert.equal(packLimitFor({ pack: "tide", config: loadHarnessConfig() }), Infinity);
  } finally {
    if (prev === undefined) delete process.env.FACET_HARNESS_CONFIG; else process.env.FACET_HARNESS_CONFIG = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
