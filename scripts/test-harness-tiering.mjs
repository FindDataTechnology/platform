import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tierHarnessForCard, turnDeadlineMsFor, cardTierInputOf, TURN_DEADLINE_MS, isBigCardTask, choose429FallbackHarness, applyBigCardCapacityFallback, applyDisabledHarnessRemap } from "./lib/harness-tiering.mjs";

// 三车道（2026-12-20 tide-harness-three-lane-routing）：
//   declared → 规范化名（claude→claude-acp、doubao→doubao-cdp）
//   大卡（acc>=3 ∨ files>=4）→ doubao-cdp（桌面 CDP 桥）
//   其余 / 空卡 → doubao-acp（官方 ACP CLI）
test("declared claude small card → claude-acp (声明永远优先，别名归一)", () => {
  assert.deepEqual(tierHarnessForCard({ acceptance: [{}], files: [{}], declared: "claude" }), {
    harness: "claude-acp", via: "declared",
  });
});

test("declared doubao big card → doubao-cdp (声明永远优先，别名归一)", () => {
  const acc = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}` }));
  const files = Array.from({ length: 6 }, (_, i) => `f${i}.js`);
  assert.deepEqual(tierHarnessForCard({ acceptance: acc, files, declared: "doubao" }), {
    harness: "doubao-cdp", via: "declared",
  });
});

test("undeclared big card (acc=3) → doubao-cdp tiered", () => {
  const acc = [{ id: "a1" }, { id: "a2" }, { id: "a3" }];
  assert.deepEqual(tierHarnessForCard({ acceptance: acc, files: [], declared: null }), {
    harness: "doubao-cdp", via: "tiered",
  });
});

test("undeclared big card (files=4) → doubao-cdp tiered", () => {
  const files = ["a.js", "b.js", "c.js", "d.js"];
  assert.deepEqual(tierHarnessForCard({ acceptance: [], files, declared: null }), {
    harness: "doubao-cdp", via: "tiered",
  });
});

test("undeclared small card (acc=2, files=3) → doubao-acp tiered (负向对照)", () => {
  const acc = [{ id: "a1" }, { id: "a2" }];
  const files = ["a.js", "b.js", "c.js"];
  assert.deepEqual(tierHarnessForCard({ acceptance: acc, files, declared: null }), {
    harness: "doubao-acp", via: "tiered",
  });
});

test("empty card → doubao-acp tiered (兜底)", () => {
  assert.deepEqual(tierHarnessForCard({ acceptance: [], files: [], declared: null }), {
    harness: "doubao-acp", via: "tiered",
  });
});

test("undeclared whitespace-only declared is treated as absent", () => {
  assert.deepEqual(tierHarnessForCard({ acceptance: [], files: [], declared: "  " }), {
    harness: "doubao-acp", via: "tiered",
  });
});
// ── Requirement 2: 回合死线跟随卡生效 harness ────────────────────────────────
test("claude-acp card gets the 40-minute clock, doubao lanes the 20-minute one", () => {
  assert.equal(turnDeadlineMsFor("claude-acp", null), 40 * 60 * 1000);
  assert.equal(turnDeadlineMsFor("claude", null), 40 * 60 * 1000);
  assert.equal(turnDeadlineMsFor("doubao-cdp", null), 20 * 60 * 1000);
  assert.equal(turnDeadlineMsFor("doubao-acp", null), 20 * 60 * 1000);
  assert.equal(turnDeadlineMsFor("doubao", null), 20 * 60 * 1000);
});

test("explicit --turn-deadline-ms wins over the harness fallback", () => {
  assert.equal(turnDeadlineMsFor("claude-acp", "5000"), 5000);
});

test("an unusable explicit value falls back to the harness clock (负向对照)", () => {
  for (const bad of [null, undefined, "", 0, -1, Number.NaN, "abc"]) {
    assert.equal(turnDeadlineMsFor("claude-acp", bad), TURN_DEADLINE_MS["claude-acp"], `bad value: ${String(bad)}`);
  }
  // An unknown harness must not inherit claude's longer clock.
  assert.equal(turnDeadlineMsFor("some-new-harness", null), TURN_DEADLINE_MS.doubao);
});

// Requirement 2's two scenarios are about the COMPOSED decision: the clock must
// follow the card's tier result, not the run-level harness. Testing the two
// functions apart would stay green if dispatch reverted to a run-level clock.
test("deadline follows the tiered/decision harness, not the run-level one", () => {
  const big = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}` }));
  const files = Array.from({ length: 6 }, (_, i) => `f${i}.js`);
  const tiered = tierHarnessForCard({ acceptance: big, files, declared: null });
  assert.equal(tiered.harness, "doubao-cdp");
  assert.equal(turnDeadlineMsFor(tiered.harness, null), 20 * 60 * 1000);

  const declared = tierHarnessForCard({ acceptance: big, files, declared: "claude" });
  assert.equal(declared.harness, "claude-acp");
  assert.equal(turnDeadlineMsFor(declared.harness, null), 40 * 60 * 1000);
});

// ── Requirement 3: drive 逐卡 tier 日志 ──────────────────────────────────────
// A real-shaped plan file, not the repo's own tasks.yaml (that directory moves
// when the change archives, which would turn a green lane red for no reason).
test("cardTierLinesOf names each card's harness and its source (declared|tiered)", async () => {
  const { cardTierLinesOf } = await import("./tide-drive.mjs");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tier-log-"));
  const dir = path.join(repo, "openspec", "changes", "demo-change");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "tasks.yaml"), [
    "tasks:",
    '  - id: "1.1"',
    "    kind: implement",
    "    files:",
    "      - a.mjs",
    "      - b.mjs",
    "      - c.mjs",
    "      - d.mjs",
    "    acceptance:",
    "      - id: big",
    "        kind: command-succeeds",
    "        command: node --test x",
    '  - id: "2.1"',
    "    kind: implement",
    "    harness: claude",
    "    files:",
    "      - e.mjs",
    "    acceptance:",
    "      - id: small-declared",
    "        kind: command-succeeds",
    "        command: node --test y",
  ].join("\n") + "\n");

  const lines = cardTierLinesOf("demo-change", { repo });
  // 3 行：2 张 implement + 1 张合成的 review-verify 判官卡（judge-synthesis 1.1
  // 起，implement-only 计划会合成判官卡，planCardSpecs 的可见形状随之多一行）。
  assert.equal(lines.length, 3, lines.join("\n"));
  // undeclared, 4 whitelist files → tiered doubao-cdp
  assert.match(lines[0], /card=1\.1 acc=1 files=4 harness=doubao-cdp\(tiered\)/);
  // declared wins regardless of size（claude 别名归一 claude-acp）
  assert.match(lines[1], /card=2\.1 acc=1 files=1 harness=claude-acp\(declared\)/);
});

test("cardTierLinesOf returns [] for a change with no plan or an unreadable plan", async () => {
  const { cardTierLinesOf } = await import("./tide-drive.mjs");
  assert.deepEqual(cardTierLinesOf("no-such-change", { repo: os.tmpdir() }), []);
});

// ── Requirement 2 wiring: the resolver that feeds admitSession/deadline ──────
// Pure-function tests alone stay green if dispatch reverts to the run-level
// harness. Drive a REAL card: buildTideTaskCard keeps acceptance on card.acceptance
// (not source.tide), so this also proves the fallback path reads real data.
test("cardTierInputOf reads acceptance off a real card (dispatch's actual input)", async () => {
  const { buildTideTaskCard } = await import("../server/tide-task-card.js");
  const card = buildTideTaskCard({
    taskId: "tier-probe", prompt: "p", waveId: "w", changeId: "c",
    repo: ".", baseSha: "abc", branch: "main", fileWhitelist: ["a.mjs"],
    deadlineSeconds: 60,
    acceptance: [{ id: "1" }, { id: "2" }, { id: "3" }],
  });
  card.source.tide.files = ["a.mjs"]; // plan cards stamp files here
  assert.equal(card.source.tide.acceptance, undefined); // prove the fallback is exercised
  const input = cardTierInputOf({ card });
  assert.equal(input.acceptance.length, 3);
  assert.deepEqual(input.files, ["a.mjs"]);
  const tiered = tierHarnessForCard(input);
  assert.deepEqual(tiered, { harness: "doubao-cdp", via: "tiered" });
  assert.equal(turnDeadlineMsFor(tiered.harness, null), 20 * 60 * 1000);
});

test("cardTierInputOf keeps a declared harness on a real card (别名归一)", async () => {
  const { buildTideTaskCard } = await import("../server/tide-task-card.js");
  const card = buildTideTaskCard({
    taskId: "tier-probe-declared", prompt: "p", waveId: "w", changeId: "c",
    repo: ".", baseSha: "abc", branch: "main", fileWhitelist: ["a.mjs"],
    deadlineSeconds: 60,
    acceptance: [{ id: "1" }, { id: "2" }, { id: "3" }],
  });
  card.source.tide.files = ["a.mjs"];
  card.source.tide.harness = "doubao";
  const input = cardTierInputOf({ card });
  const tiered = tierHarnessForCard(input);
  assert.deepEqual(tiered, { harness: "doubao-cdp", via: "declared" });
  assert.equal(turnDeadlineMsFor(tiered.harness, null), 20 * 60 * 1000);
});

// ── 大卡 fallback 优先 claude-acp（2026-12-20 用户裁决：CDP 不行先派 claude）──
test("isBigCardTask: acc>=3 或 files>=4 = 大卡；declared 不改变体量判定", () => {
  const make = (tide, acceptance = []) => ({ card: { source: { tide }, acceptance } });
  assert.equal(isBigCardTask(make({ acceptance: [{ id: "a" }, { id: "b" }, { id: "c" }] })), true);
  assert.equal(isBigCardTask(make({ files: ["a", "b", "c", "d"] })), true);
  assert.equal(isBigCardTask(make({ acceptance: [{ id: "a" }], files: ["a"] }, [{ id: "1" }, { id: "2" }])), false);
  assert.equal(isBigCardTask(make({ harness: "doubao", acceptance: [{ id: "a" }, { id: "b" }, { id: "c" }] })), true);
});

test("choose429FallbackHarness: 大卡 doubao-cdp 冷却 → 优先 claude-acp，小卡仍走 doubao-acp", () => {
  const ladder = ["doubao-cdp", "doubao-acp", "claude-acp"];
  const available = ["doubao-acp", "claude-acp"];
  assert.equal(choose429FallbackHarness({ current: "doubao-cdp", ladder, available, big: true }), "claude-acp");
  assert.equal(choose429FallbackHarness({ current: "doubao-cdp", ladder, available, big: false }), "doubao-acp");
  // claude 也不可用时，大卡退回剩余可用（doubao-acp）
  assert.equal(choose429FallbackHarness({ current: "doubao-cdp", ladder, available: ["doubao-acp"], big: true }), "doubao-acp");
  assert.equal(choose429FallbackHarness({ current: "doubao-cdp", ladder, available: [], big: true }), null);
});

test("choose429FallbackHarness: 阶梯含 codex-acp 时大卡优先 codex-acp，且 40 分钟死线", () => {
  const ladder = ["doubao-cdp", "doubao-acp", "codex-acp"];
  const available = ["doubao-acp", "codex-acp"];
  assert.equal(choose429FallbackHarness({ current: "doubao-cdp", ladder, available, big: true }), "codex-acp");
  assert.equal(choose429FallbackHarness({ current: "doubao-cdp", ladder, available, big: false }), "doubao-acp");
  assert.equal(turnDeadlineMsFor("codex-acp", null), 40 * 60 * 1000);
});

test("choose429FallbackHarness: 大卡主通道切到 doubao-acp 后，429 仍优先 codex/claude", () => {
  const ladder = ["doubao-acp", "codex-acp", "claude-acp"];
  const available = ["codex-acp", "claude-acp"];
  assert.equal(choose429FallbackHarness({ current: "doubao-acp", ladder, available, big: true }), "codex-acp");
  assert.equal(choose429FallbackHarness({ current: "doubao-acp", ladder, available, big: false }), "codex-acp");
});

test("applyDisabledHarnessRemap: disabled doubao-cdp → priority 首个可用 doubao-acp；其它通道不动", () => {
  const cfg = { priority: ["doubao-acp", "codex-acp", "claude-acp"], disabledHarnesses: ["doubao-cdp"] };
  assert.equal(applyDisabledHarnessRemap({ harness: "doubao-cdp", via: "tiered" }, cfg).harness, "doubao-acp");
  assert.equal(applyDisabledHarnessRemap({ harness: "doubao-cdp", via: "declared" }, cfg).harness, "doubao-acp");
  assert.equal(applyDisabledHarnessRemap({ harness: "claude-acp", via: "declared" }, cfg).harness, "claude-acp");
  assert.equal(applyDisabledHarnessRemap({ harness: "doubao-cdp", via: "tiered" }, { disabledHarnesses: [] }).harness, "doubao-cdp");
});

// ── 大卡容量兜底（tide-bigcard-harness-fallback）────────────────────────────
const bigCdpResolved = { harness: "doubao-cdp", via: "declared", rolePref: {}, escalation: null };
const capacityBase = {
  big: true,
  perHourFor: { "doubao-cdp": 140, "codex-acp": "unlimited", "claude-acp": "unlimited" },
  perHarness: { "doubao-cdp": 32 },
  snapshot: { liveByHarness: { "doubao-cdp": 2 }, openedInWindow: { "doubao-cdp": 138 } },
  pool: { id: "big-card-fallback", members: ["codex-acp", "claude-acp"], maxLive: 8 },
  available: ["codex-acp", "claude-acp"],
};

test("applyBigCardCapacityFallback: 大卡 cdp nearFull → 首选 codex-acp 并留痕", () => {
  const r = applyBigCardCapacityFallback(bigCdpResolved, capacityBase);
  assert.equal(r.harness, "codex-acp");
  assert.equal(r.via, "declared", "原 via 保留，容量兜底另记字段");
  assert.equal(r.capacityFallbackFrom, "doubao-cdp");
  assert.equal(r.capacityFallbackReason, "hour-window");
  assert.deepEqual(r.capacityFallbackPool, { id: "big-card-fallback", live: 0, maxLive: 8 });
});

test("applyBigCardCapacityFallback: codex 不可用/自身满窗 → claude-acp", () => {
  const byAvail = applyBigCardCapacityFallback(bigCdpResolved, { ...capacityBase, available: ["claude-acp"] });
  assert.equal(byAvail.harness, "claude-acp");
  assert.equal(byAvail.capacityFallbackFrom, "doubao-cdp");
  const byCodexHour = applyBigCardCapacityFallback(bigCdpResolved, {
    ...capacityBase,
    perHourFor: { ...capacityBase.perHourFor, "codex-acp": 10 },
    snapshot: { liveByHarness: {}, openedInWindow: { "doubao-cdp": 138, "codex-acp": 10 } },
  });
  assert.equal(byCodexHour.harness, "claude-acp");
});

test("applyBigCardCapacityFallback: 池内合计 live=8 → 不溢出；live 并发满也触发", () => {
  const fullPool = applyBigCardCapacityFallback(bigCdpResolved, {
    ...capacityBase,
    snapshot: { liveByHarness: { "codex-acp": 3, "claude-acp": 5 }, openedInWindow: { "doubao-cdp": 139 } },
  });
  assert.equal(fullPool, bigCdpResolved, "池满时原样返回（深等）");

  const liveFull = applyBigCardCapacityFallback(bigCdpResolved, {
    ...capacityBase,
    snapshot: { liveByHarness: { "doubao-cdp": 32 }, openedInWindow: { "doubao-cdp": 10 } },
  });
  assert.equal(liveFull.harness, "codex-acp");
  assert.equal(liveFull.capacityFallbackReason, "live-concurrency");
});

test("applyBigCardCapacityFallback: 小卡 / 未饱和 / 非豆包主通道 → 原样返回", () => {
  assert.equal(applyBigCardCapacityFallback(bigCdpResolved, { ...capacityBase, big: false }), bigCdpResolved);
  assert.equal(applyBigCardCapacityFallback(bigCdpResolved, {
    ...capacityBase,
    snapshot: { liveByHarness: {}, openedInWindow: { "doubao-cdp": 10 } },
  }), bigCdpResolved);
  const claude = { harness: "claude-acp", via: "tiered" };
  assert.equal(applyBigCardCapacityFallback(claude, { ...capacityBase, snapshot: { liveByHarness: {}, openedInWindow: { "claude-acp": 99 } } }), claude);
  const acpUnder = { harness: "doubao-acp", via: "tiered" };
  const acpCfg = {
    ...capacityBase,
    perHourFor: { "doubao-acp": 100, "codex-acp": "unlimited", "claude-acp": "unlimited" },
    perHarness: { "doubao-acp": 32 },
    snapshot: { liveByHarness: {}, openedInWindow: { "doubao-acp": 10 } },
  };
  assert.equal(applyBigCardCapacityFallback(acpUnder, acpCfg), acpUnder);
  assert.equal(applyBigCardCapacityFallback(bigCdpResolved, { ...capacityBase, available: [] }), bigCdpResolved);
});

test("applyBigCardCapacityFallback: 大卡 doubao-acp 100/h 达 98 nearFull → codex-acp；小卡不溢出", () => {
  const resolved = { harness: "doubao-acp", via: "tiered", rolePref: {}, escalation: null };
  const cfg = {
    big: true,
    perHourFor: { "doubao-acp": 100, "codex-acp": "unlimited", "claude-acp": "unlimited" },
    perHarness: { "doubao-acp": 32 },
    snapshot: { liveByHarness: { "doubao-acp": 4 }, openedInWindow: { "doubao-acp": 98 } },
    pool: { id: "big-card-fallback", members: ["codex-acp", "claude-acp"], maxLive: 8 },
    available: ["codex-acp", "claude-acp"],
  };
  const r = applyBigCardCapacityFallback(resolved, cfg);
  assert.equal(r.harness, "codex-acp");
  assert.equal(r.capacityFallbackFrom, "doubao-acp");
  assert.equal(r.capacityFallbackReason, "hour-window");
  assert.equal(applyBigCardCapacityFallback(resolved, { ...cfg, big: false }).harness, "doubao-acp");
});
