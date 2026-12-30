// lib/ci-path-tier.test.mjs —— ci-path-tiered-gates 1.1 分档纯函数红绿对照。
// 验收：tier-pure（grep tierOf + node --test lib/ci-path-tier.test.mjs）。
// 正例：data/docs/area/code 四档；负例：非白名单路径、混合面、空/非法输入一律 fail-closed。
import test from "node:test";
import assert from "node:assert/strict";

import { tierOf } from "./ci-path-tier.js";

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