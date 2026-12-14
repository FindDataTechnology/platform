// Tool-risk enrichment and dashboard KPI slots (openspec: sharpen-pack-pillars).
// Run: node --test lib/pack-pillars.test.js

import { test } from "node:test";
import assert from "node:assert/strict";

import { derivePillars } from "./pack-pillars.js";

const MANIFEST = {
  name: "风险夹具",
  mcpServers: [{ registryName: "fd-erp-ledger-mcp", allowTools: ["list_fees", "post_event", "confirm_proposal"] }],
  agents: [
    { id: "watcher", name: "巡检岗", persona: "只读。", resources: { mcpTools: { "fd-erp-ledger-mcp": ["list_fees"] } } },
    { id: "decider", name: "拍板岗", persona: "过门。", resources: { mcpTools: { "fd-erp-ledger-mcp": ["confirm_proposal"] } } },
  ],
  console: { headline: "kpi.fees", blocks: [{ block: "kpi" }] },
  fleet: {
    name: "风险夹具",
    members: [
      { ref: "watcher", title: "巡检岗", target: { kind: "pack-preset", presetId: "watcher" }, kpiSlots: [{ key: "fees", label: "核费" }] },
      { ref: "decider", title: "拍板岗", target: { kind: "pack-preset", presetId: "decider" }, kpiSlots: [{ key: "confirmed", label: "已确认", unit: "笔" }] },
    ],
  },
};

const TOOL_RISK = {
  "fd-erp-ledger-mcp": { list_fees: "read", post_event: "write", confirm_proposal: "destructive" },
};

test("有风险表：每岗每个工具带 name 与 risk", () => {
  const d = derivePillars(MANIFEST, { toolRisk: TOOL_RISK });
  assert.equal(d.toolkit.state, "present");
  const watcher = d.toolkit.roles.find((r) => r.agentId === "watcher");
  assert.deepEqual(watcher.effective["fd-erp-ledger-mcp"], [{ name: "list_fees", risk: "read" }]);
  const decider = d.toolkit.roles.find((r) => r.agentId === "decider");
  assert.deepEqual(decider.effective["fd-erp-ledger-mcp"], [{ name: "confirm_proposal", risk: "destructive" }]);
});

test("无风险表：名字照出，risk 全 null 且不抛错（未知 ≠ 读/写）", () => {
  const d = derivePillars(MANIFEST);
  for (const role of d.toolkit.roles) {
    for (const tools of Object.values(role.effective)) {
      for (const tool of tools) {
        assert.equal(typeof tool.name, "string");
        assert.equal(tool.risk, null);
      }
    }
  }
});

test("派生两次逐字段相同（enrichment 不引入隐藏状态）", () => {
  assert.deepEqual(derivePillars(MANIFEST, { toolRisk: TOOL_RISK }), derivePillars(MANIFEST, { toolRisk: TOOL_RISK }));
});

test("看板槽位按岗位归属，缺省时不返回空数组", () => {
  const d = derivePillars(MANIFEST, { toolRisk: TOOL_RISK });
  assert.deepEqual(d.dashboard.slots, [
    { ref: "watcher", label: "核费", unit: null },
    { ref: "decider", label: "已确认", unit: "笔" },
  ]);
  const noSlots = derivePillars({ console: MANIFEST.console });
  assert.equal("slots" in noSlots.dashboard, false);
});
