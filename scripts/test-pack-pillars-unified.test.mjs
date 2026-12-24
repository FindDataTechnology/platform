// ── Unified pillar projection (pack-native dashboards/toolkits) ─────────────
//
// The agent spec sheet consumes ONLY `derivePillars()`. A pack declaring
// `dashboards[]` / `toolkits[]` must show through that same projection — not
// through a second reader on the web side — while old manifests keep their
// exact prior shape (no empty `boards` / `toolkits` keys invented).
//
//   node --test scripts/test-pack-pillars-unified.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { derivePillars, PILLAR_STATE } from "../lib/pack-pillars.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const PILLARS_SRC = join(HERE, "..", "lib", "pack-pillars.js");
const TYPES_SRC = join(HERE, "..", "web", "src", "lib", "packs-api.ts");

const UNIFIED = {
  name: "统一投影夹具",
  description: "多看板 + 多工具包",
  mcpServers: [
    { registryName: "srv-a", allowTools: ["t1", "t2", "t3"] },
    { registryName: "srv-b", fullSurface: true, fullSurfaceReason: "需要全域" },
  ],
  toolkits: [
    {
      id: "core",
      title: "核心工具包",
      description: "只读一条工具",
      mcpServers: [{ registryName: "srv-a", allowTools: ["t1"] }],
    },
    { id: "ops", title: "运维工具包", mcpServers: ["srv-b"] },
  ],
  agents: [
    {
      id: "role-a",
      name: "甲岗",
      persona: "你是甲岗。",
      resources: { mcpServers: ["srv-a"], mcpTools: { "srv-a": ["t1"] }, toolkits: ["core"] },
    },
    {
      id: "role-b",
      name: "乙岗",
      persona: "你是乙岗。",
      resources: { toolkits: ["ops"] },
    },
  ],
  console: {
    headline: "kpi.hit_rate",
    blocks: [{ block: "kpi" }, { block: "stream" }],
  },
  dashboard: {
    entry: "web/a.html",
    assetsDir: "web/",
    title: "旧单看板",
    files: { "web/a.html": "<!doctype html><html><body>a</body></html>" },
  },
  dashboards: [
    {
      id: "overview",
      title: "总览看板",
      entry: "web/o.html",
      assetsDir: "web/",
      height: 520,
      files: { "web/o.html": "<!doctype html><html><body>o</body></html>" },
    },
  ],
};

test("一个 pack 的 console + 多 dashboard + 多 toolkit 走同一份派生", () => {
  const d = derivePillars(UNIFIED);

  assert.equal(d.dashboard.state, PILLAR_STATE.PRESENT);
  assert.equal(d.dashboard.blocks.length, 2, "console 派生保持原样");
  assert.deepEqual(
    d.dashboard.boards.map((b) => ({ id: b.id, legacy: b.legacy, title: b.title })),
    [
      { id: "default", legacy: true, title: "旧单看板" },
      { id: "overview", legacy: false, title: "总览看板" },
    ],
  );
  assert.equal(d.dashboard.boards[1].fileCount, 1);
  assert.equal(d.dashboard.boards[1].height, 520);

  assert.equal(d.toolkit.state, PILLAR_STATE.PRESENT);
  assert.equal(d.toolkit.toolkits.length, 2);
  assert.deepEqual(d.toolkit.toolkits.map((tk) => tk.id), ["core", "ops"]);
  assert.deepEqual(d.toolkit.toolkits[0].roles, ["role-a"]);
  assert.deepEqual(d.toolkit.toolkits[1].roles, ["role-b"]);

  const roleA = d.toolkit.roles.find((r) => r.agentId === "role-a");
  assert.deepEqual(roleA.toolkits, ["core"], "岗位绑定回显");
  assert.deepEqual(roleA.effectiveServers, ["srv-a"]);
  assert.deepEqual(roleA.effective["srv-a"].map((t) => t.name), ["t1"]);

  const roleB = d.toolkit.roles.find((r) => r.agentId === "role-b");
  assert.deepEqual(roleB.toolkits, ["ops"]);
  assert.deepEqual(roleB.effectiveServers, ["srv-b"]);
});

test("只有 dashboards[] 的 pack 也走 dashboard 支柱（无需伪造 console）", () => {
  const d = derivePillars({
    name: "纯看板包",
    dashboards: [
      { id: "one", title: "看板一", entry: "web/one.html", assetsDir: "web/", files: { "web/one.html": "<html>1</html>" } },
      { id: "two", title: "看板二", entry: "web/two.html", assetsDir: "web/", files: { "web/two.html": "<html>2</html>" } },
    ],
  });
  assert.equal(d.dashboard.state, PILLAR_STATE.PRESENT);
  assert.equal(d.dashboard.blocks, undefined, "未声明 console 不得造空 blocks");
  assert.equal(d.dashboard.headline, undefined);
  assert.deepEqual(d.dashboard.boards.map((b) => b.id), ["one", "two"]);
  assert.equal(d.toolkit.state, PILLAR_STATE.UNDECLARED);
});

test("旧包不新增 boards/toolkits 键（逐字节兼容）", () => {
  const d = derivePillars({
    name: "旧包",
    console: { blocks: [{ block: "kpi" }] },
    mcpServers: [{ registryName: "srv-a", allowTools: ["t1", "t2"] }],
    agents: [{ id: "role-a", resources: { mcpTools: { "srv-a": ["t1"] } } }],
  });
  assert.equal(d.dashboard.state, PILLAR_STATE.PRESENT);
  assert.equal("boards" in d.dashboard, false);
  assert.equal(d.toolkit.state, PILLAR_STATE.PRESENT);
  assert.equal("toolkits" in d.toolkit, false);
  assert.equal("toolkits" in d.toolkit.roles[0], false);
});

test("坏 dashboard / 坏 toolkits 如实返回 invalid 并带路径", () => {
  const badDash = derivePillars({
    name: "坏看板",
    dashboards: [
      { id: "dup", entry: "a.html", assetsDir: "", files: { "a.html": "<html></html>" } },
      { id: "dup", entry: "b.html", assetsDir: "", files: { "b.html": "<html></html>" } },
    ],
  });
  assert.equal(badDash.dashboard.state, PILLAR_STATE.INVALID);
  assert.ok(badDash.dashboard.errors.some((e) => /dashboard/i.test(e.error)), JSON.stringify(badDash.dashboard.errors));

  const badToolkit = derivePillars({
    name: "坏工具包",
    mcpServers: [{ registryName: "srv-a", allowTools: ["t1"] }],
    toolkits: [{ id: "ops", title: "运维", mcpServers: ["srv-missing"] }],
  });
  assert.equal(badToolkit.toolkit.state, PILLAR_STATE.INVALID);
  assert.ok(badToolkit.toolkit.errors.some((e) => /toolkits/.test(e.path) && /srv-missing/.test(e.error)), JSON.stringify(badToolkit.toolkit.errors));
});

test("agent 作用域下命名工具包的绑定岗位也按作用域裁剪", () => {
  const d = derivePillars(UNIFIED, { agentId: "role-a" });
  assert.equal(d.toolkit.roles.length, 1);
  assert.equal(d.toolkit.roles[0].agentId, "role-a");
  assert.deepEqual(d.toolkit.toolkits.find((t) => t.id === "core").roles, ["role-a"]);
  assert.deepEqual(d.toolkit.toolkits.find((t) => t.id === "ops").roles, []);
});

test("SpecPillars 类型镜像声明了新字段", () => {
  const src = readFileSync(TYPES_SRC, "utf8");
  const dashHead = src.indexOf("dashboard: {");
  const dashSeg = src.slice(dashHead, src.indexOf("};", dashHead));
  assert.match(dashSeg, /\bboards\?:\s*\{/);
  assert.match(dashSeg, /\blegacy:\s*boolean/);
  const tkHead = src.indexOf("toolkit: {");
  const tkSeg = src.slice(tkHead, src.indexOf("dashboard: {", tkHead));
  assert.match(tkSeg, /\btoolkits\?:\s*\{/);
  assert.match(tkSeg, /\broles:\s*\(string \| null\)\[\]/);
});

test("AgentSpecSheet 渲染入口读取 pillars.dashboard.boards 与 pillars.toolkit.toolkits", () => {
  const sheet = readFileSync(join(HERE, "..", "web", "src", "components", "packs", "AgentSpecSheet.tsx"), "utf8");
  assert.match(sheet, /dashboard\.boards/);
  assert.match(sheet, /toolkit\.toolkits/);
  assert.match(sheet, /packDashboardHref/);
  // 确保派生模块确实导入了共享规范而不是在 UI 重写规则
  const pillarsSrc = readFileSync(PILLARS_SRC, "utf8");
  assert.match(pillarsSrc, /normalizeDashboardDeclarations/);
  assert.match(pillarsSrc, /normalizeToolkits/);
});