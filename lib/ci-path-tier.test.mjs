// lib/ci-path-tier.test.mjs —— ci-path-tiered-gates 1.1 分档纯函数红绿对照。
// 验收：tier-pure（grep tierOf + node --test lib/ci-path-tier.test.mjs）。
// 正例：data/docs/area/code 四档；负例：非白名单路径、混合面、空/非法输入一律 fail-closed。
import test from "node:test";
import assert from "node:assert/strict";

import { isAreaPath, tierOf } from "./ci-path-tier.js";
import { isTideFacetAreaFile, unitFiles } from "../scripts/unit-shard.mjs";

// ── data 档 ────────────────────────────────────────────────────────

test("data: market-catalog.json + packs manifest → data + gates/pack-contracts", () => {
  assert.deepEqual(
    tierOf(["market-catalog.json", "packs/memory/manifest.json"]),
    { tier: "data", suites: ["gates", "pack-contracts"] },
  );
});

test("data: openspec yaml 在 openspec/ 白名单内", () => {
  assert.deepEqual(
    tierOf(["openspec/changes/ci-path-tiered-gates/tasks.yaml"]),
    { tier: "data", suites: ["gates", "pack-contracts"] },
  );
});

test("data: packs/ 下嵌套 json", () => {
  assert.equal(tierOf(["packs/foo/bar/baz.json"]).tier, "data");
});

test("data: ./ 前缀归一化后仍在白名单", () => {
  assert.equal(tierOf(["./packs/memory/manifest.json"]).tier, "data");
});

// ── docs 档 ────────────────────────────────────────────────────────

test("docs: 单个 .md → docs + lint", () => {
  assert.deepEqual(tierOf(["a.md"]), { tier: "docs", suites: ["lint"] });
});

test("docs: 多个 .md（含 docs/ 子目录）", () => {
  assert.deepEqual(
    tierOf(["README.md", "docs/runbooks/x.md"]),
    { tier: "docs", suites: ["lint"] },
  );
});

// ── area 档（tide/facet 自有面，白名单收窄）─────────────────────────

test("area: facet/ 与 tide 自有文件 → area + gates", () => {
  assert.deepEqual(tierOf(["facet/board-dispatch.js"]), {
    tier: "area",
    suites: ["gates"],
  });
  assert.deepEqual(
    tierOf(["scripts/tide-drive.mjs", "lib/wave-ledger.js", "lib/harness-alias.js"]),
    { tier: "area", suites: ["gates"] },
  );
  // 归一化：./ 前缀的 facet 路径同样是 area（旧副本不剥 ./，会落到 code）。
  assert.equal(tierOf(["./facet/board-dispatch.js"]).tier, "area");
});

// ── area 白名单单一真源（2026-12-20 CI 红复盘）──────────────────────
//
// 事故：area 白名单曾有两份手抄副本——lib/ci-path-tier.js::isAreaPath 与
// scripts/unit-shard.mjs::isTideFacetAreaFile。注释写着「同源」，但没有任何
// 断言钉住。area 热补 4780df11a7 只改了 lib 一侧，快照 4faee48f 的 unit shard
// 4/8 在 lib/ci-path-tier.test.mjs:48 红（期望 code+all，实得 area+gates）。
// 现在 unit-shard 直接复用 isAreaPath：先钉死「同一个函数」，再用真实单元
// 测试清单跑一遍，手抄分叉（哪怕行为只在个别路径上不同）都会当场红。

test("area 白名单只有一个实现：unit-shard 的 isTideFacetAreaFile === isAreaPath", () => {
  assert.equal(
    isTideFacetAreaFile,
    isAreaPath,
    "scripts/unit-shard.mjs 必须复用 lib/ci-path-tier.js::isAreaPath，不许保留第二份白名单",
  );
});

test("area 白名单在真实单元测试清单上可用且不吞全量", () => {
  const files = unitFiles();
  assert.ok(files.length > 400, `expected the real unit suite, got ${files.length}`);
  const area = files.filter((f) => isTideFacetAreaFile(f));
  assert.ok(area.length > 100, `area subset collapsed to ${area.length} of ${files.length}`);
  assert.ok(area.length < files.length, "area subset must not swallow the whole suite");
  // 真实样本两侧各一个：facet 自己的测试必须在，paas 普通测试必须不在。
  assert.ok(area.includes("facet/cli/init.test.mjs"), "facet suite must stay in area");
  assert.ok(!area.includes("lib/broadcast-audience.test.js"), "plain paas suite must stay out of area");
  for (const f of files) {
    assert.equal(isTideFacetAreaFile(f), isAreaPath(f), `area 判定漂移：${f}`);
  }
});

test("area: 名含 tide 的 server 文件归 area", () => {
  assert.deepEqual(tierOf(["server/tide-gate.js"]), {
    tier: "area",
    suites: ["gates"],
  });
});

// ── code 档与负例 ──────────────────────────────────────────────────

test("code: 非 tide 源码文件 → code + all", () => {
  assert.deepEqual(tierOf(["server/auth.js"]), {
    tier: "code",
    suites: ["all"],
  });
});

test("混合面：packs json + web 源码 → code（按最重者）", () => {
  assert.deepEqual(tierOf(["packs/x.json", "web/src/App.tsx"]), {
    tier: "code",
    suites: ["all"],
  });
});

test("负例：未知目录的 json → code（白名单外不缩面）", () => {
  assert.deepEqual(tierOf(["unknown/new-dir/x.json"]), {
    tier: "code",
    suites: ["all"],
  });
});

test("负例：根级其它 json 不在白名单 → code", () => {
  assert.equal(tierOf(["market-catalog-skills.json"]).tier, "code");
  assert.equal(tierOf(["package.json"]).tier, "code");
});

test("负例：packs/ 内的非 json/yaml 文件 → code", () => {
  assert.equal(tierOf(["packs/memory/index.js"]).tier, "code");
});

test("负例：目录前缀必须带斜杠（packs-evil/ 不算 packs/）", () => {
  assert.equal(tierOf(["packs-evil/x.json"]).tier, "code");
});

test("负例：路径穿越 packs/../ 不可分类 → code", () => {
  assert.equal(tierOf(["packs/../server/x.json"]).tier, "code");
});

test("混合面：docs + data → data（data 重于 docs）", () => {
  assert.deepEqual(
    tierOf(["README.md", "packs/x.json"]),
    { tier: "data", suites: ["gates", "pack-contracts"] },
  );
});

test("负例：空输入 / 非数组 → code fail-closed", () => {
  assert.deepEqual(tierOf([]), { tier: "code", suites: ["all"] });
  assert.deepEqual(tierOf(null), { tier: "code", suites: ["all"] });
  assert.deepEqual(tierOf("packs/x.json"), { tier: "code", suites: ["all"] });
});

test("负例：非法条目（非字符串）→ code fail-closed", () => {
  assert.equal(tierOf(["packs/x.json", null]).tier, "code");
  assert.equal(tierOf([42]).tier, "code");
});

test("返回值 suites 是副本，调用方修改不影响后续调用", () => {
  const first = tierOf(["packs/x.json"]);
  first.suites.push("mutated");
  assert.deepEqual(tierOf(["packs/x.json"]).suites, [
    "gates",
    "pack-contracts",
  ]);
});
