// @ 候选与解析单测（conversation-multi-agent-ux 1.2）。
//
// 判据：候选=已装 preset 名录（隐藏规则沿用 presetsMessage）+ fleet 未归档
// persona 成员按标题；非 persona 成员（cluster/tool/a2a）不入候选；
// resolveMentionTargets 按 kind:id 去重、未知角色返回 ok:false
// code:unknown_mention 并点名；GET /api/chat/mention-candidates 路由注册
// 返回 { candidates }。

import assert from "node:assert/strict";
import test, { after } from "node:test";

import {
  filterVisiblePresets,
  buildMemberCandidates,
  buildMentionCandidates,
  resolveMentionTargets,
} from "./chat-mentions.js";
import { registerChatMentionRoutes } from "./routes/chat-mentions.js";
import { setFleetDatabase } from "./routes/fleets-db.js";

// ── filterVisiblePresets ───────────────────────────────────────────────────

test("无隐藏角色时名录原样返回", () => {
  const presets = [{ id: "preset-a", name: "A" }];
  assert.deepEqual(filterVisiblePresets(presets, { currentPreset: "preset-a", hiddenRosterIds: [] }), presets);
  assert.equal(filterVisiblePresets(presets, {}), presets);
});

test("隐藏角色生成的 preset 被过滤，当前 preset 恒保留", () => {
  const presets = [
    { id: "preset-a", name: "A" },
    { id: "agent-hidden", name: "隐藏角色" },
    { id: "preset-c", name: "C" },
  ];
  const out = filterVisiblePresets(presets, {
    currentPreset: "preset-a",
    hiddenRosterIds: ["agent-hidden"],
  });
  assert.deepEqual(out, [{ id: "preset-a", name: "A" }, { id: "preset-c", name: "C" }]);
  // 当前 preset 即使命中隐藏名单也保留（头部标签不降级为裸 id）
  const kept = filterVisiblePresets(presets, {
    currentPreset: "agent-hidden",
    hiddenRosterIds: ["agent-hidden"],
  });
  assert.deepEqual(
    kept,
    [
      { id: "preset-a", name: "A" },
      { id: "agent-hidden", name: "隐藏角色" },
      { id: "preset-c", name: "C" },
    ],
  );
});

// ── buildMemberCandidates ─────────────────────────────────────────────────

test("persona/auditor 成员入候选，cluster/tool/a2a 不入", () => {
  const fleets = [
    {
      id: "f1",
      name: "合同团队",
      state: "active",
      members: [
        { id: "m1", title: "架构师", targetKind: "persona", targetId: "preset-arch" },
        { id: "m2", title: "巡检员", targetKind: "auditor", targetId: "preset-audit" },
        { id: "m3", title: "工具位", targetKind: "tool", targetId: "x" },
        { id: "m4", title: "集群位", targetKind: "cluster", targetId: "y" },
        { id: "m5", title: "对端", targetKind: "a2a", targetId: "z" },
      ],
    },
  ];
  const out = buildMemberCandidates(fleets);
  assert.deepEqual(out, [
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
    { kind: "member", id: "m2", title: "巡检员", presetId: "preset-audit", fleetTitle: "合同团队" },
  ]);
});

test("归档 fleet 的成员不入候选", () => {
  const fleets = [
    { id: "f1", name: "团队", state: "archived", members: [{ id: "m1", title: "甲", targetKind: "persona", targetId: "p" }] },
    { id: "f2", name: "活跃团队", state: "active", members: [{ id: "m2", title: "乙", targetKind: "persona", targetId: "q" }] },
  ];
  const out = buildMemberCandidates(fleets);
  assert.deepEqual(out, [
    { kind: "member", id: "m2", title: "乙", presetId: "q", fleetTitle: "活跃团队" },
  ]);
});

test("空/未注入输入不炸，返回空候选", () => {
  assert.deepEqual(buildMemberCandidates(undefined), []);
  assert.deepEqual(buildMemberCandidates([]), []);
});

// ── buildMentionCandidates ─────────────────────────────────────────────────

test("候选合并：preset 在前、member 在后，形状带 kind/title", () => {
  const out = buildMentionCandidates({
    presets: [{ id: "preset-a", name: "合同审查官" }],
    fleets: [
      {
        id: "f1",
        name: "合同团队",
        state: "active",
        members: [{ id: "m1", title: "架构师", targetKind: "persona", targetId: "preset-arch" }],
      },
    ],
    currentPreset: "preset-a",
    hiddenRosterIds: [],
  });
  assert.deepEqual(out, [
    { kind: "preset", id: "preset-a", title: "合同审查官" },
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
  ]);
});

// ── resolveMentionTargets ──────────────────────────────────────────────────

test("重复 @ 同角色按 kind:id 去重，只保留一个 target", () => {
  const candidates = [
    { kind: "preset", id: "preset-a", title: "A" },
    { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "团队" },
  ];
  const out = resolveMentionTargets({
    mentions: [
      { kind: "preset", id: "preset-a", title: "A" },
      { kind: "preset", id: "preset-a", title: "A" },
      { kind: "member", id: "m1", title: "架构师" },
    ],
    candidates,
  });
  assert.deepEqual(out, { ok: true, targets: candidates });
});

test("未知角色返回 ok:false code:unknown_mention 并点名该角色", () => {
  const candidates = [{ kind: "preset", id: "preset-a", title: "A" }];
  const bad = { kind: "preset", id: "ghost", title: "已删除角色" };
  assert.deepEqual(resolveMentionTargets({ mentions: [bad], candidates }), {
    ok: false,
    code: "unknown_mention",
    mention: bad,
  });
});

test("未知角色在合法角色之后仍报错（不静默丢弃）", () => {
  const candidates = [{ kind: "preset", id: "preset-a", title: "A" }];
  const out = resolveMentionTargets({
    mentions: [
      { kind: "preset", id: "preset-a", title: "A" },
      { kind: "member", id: "m-ghost", title: "影子" },
    ],
    candidates,
  });
  assert.equal(out.ok, false);
  assert.equal(out.code, "unknown_mention");
  assert.deepEqual(out.mention, { kind: "member", id: "m-ghost", title: "影子" });
});

test("空 mentions 解析为空 targets", () => {
  assert.deepEqual(resolveMentionTargets({ mentions: [], candidates: [] }), { ok: true, targets: [] });
  assert.deepEqual(resolveMentionTargets({ mentions: undefined, candidates: [] }), { ok: true, targets: [] });
});

// ── 路由 GET /api/chat/mention-candidates ──────────────────────────────────

function fakeFleetDb() {
  return {
    listFleets: () => [
      { id: "f1", name: "合同团队", state: "active" },
      { id: "f2", name: "归档团队", state: "archived" },
    ],
    listMembers: (fid) =>
      fid === "f1"
        ? [
            { id: "m1", title: "架构师", targetKind: "persona", targetId: "preset-arch" },
            { id: "m2", title: "巡检员", targetKind: "auditor", targetId: "preset-audit" },
            { id: "m3", title: "工具位", targetKind: "tool", targetId: "x" },
            { id: "m4", title: "集群位", targetKind: "cluster", targetId: "y" },
          ]
        : [],
  };
}

function harness(ctx) {
  const routes = {};
  const app = { get: (p, h) => { routes[p] = h; } };
  registerChatMentionRoutes({ app, ...ctx });
  const call = async () => {
    let statusCode = 200;
    let body;
    const res = {
      status(c) { statusCode = c; return this; },
      json(b) { body = b; return this; },
    };
    await routes["/api/chat/mention-candidates"]({ query: {} }, res);
    return { statusCode, body };
  };
  return { routes, call };
}

test("路由注册返回 { candidates }（preset 隐藏规则 + 成员过滤）", async () => {
  setFleetDatabase(fakeFleetDb());
  try {
    const { call } = harness({
      getAgentPresets: async () => [
        { id: "preset-a", name: "合同审查官" },
        { id: "review-agent", name: "隐藏角色" },
      ],
      currentPreset: "preset-a",
      db: { getHiddenAgents: () => ["Review.Agent"] }, // rosterPresetId 折算为 review-agent
    });
    const r = await call();
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.body, {
      candidates: [
        { kind: "preset", id: "preset-a", title: "合同审查官" },
        { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
        { kind: "member", id: "m2", title: "巡检员", presetId: "preset-audit", fleetTitle: "合同团队" },
      ],
    });
  } finally {
    setFleetDatabase(null);
  }
});

test("当前 preset 被隐藏时路由仍保留它", async () => {
  setFleetDatabase(fakeFleetDb());
  try {
    const { call } = harness({
      getAgentPresets: async () => [
        { id: "preset-a", name: "合同审查官" },
        { id: "review-agent", name: "隐藏角色" },
      ],
      currentPreset: "review-agent",
      db: { getHiddenAgents: () => ["Review.Agent"] },
    });
    const r = await call();
    assert.equal(r.statusCode, 200);
    // 顺序不变（过滤保序）：preset-a 在前，被隐藏的 review-agent 因是当前
    // preset 恒保留在后
    assert.deepEqual(
      r.body.candidates.filter((c) => c.kind === "preset").map((c) => c.id),
      ["preset-a", "review-agent"],
    );
  } finally {
    setFleetDatabase(null);
  }
});

test("无 getAgentPresets 的 ctx 仍出成员候选（不炸）", async () => {
  setFleetDatabase(fakeFleetDb());
  try {
    const { call } = harness({ currentPreset: null });
    const r = await call();
    assert.equal(r.statusCode, 200);
    assert.deepEqual(r.body, {
      candidates: [
        { kind: "member", id: "m1", title: "架构师", presetId: "preset-arch", fleetTitle: "合同团队" },
        { kind: "member", id: "m2", title: "巡检员", presetId: "preset-audit", fleetTitle: "合同团队" },
      ],
    });
  } finally {
    setFleetDatabase(null);
  }
});

test("getAgentPresets 抛错 → 500（publicError），不静默出空候选", async () => {
  setFleetDatabase(fakeFleetDb());
  try {
    const { call } = harness({
      getAgentPresets: async () => {
        throw new Error("dsh bridge down");
      },
      currentPreset: null,
      db: {},
    });
    const r = await call();
    assert.equal(r.statusCode, 500);
    // 5xx 走 publicError 泛化面：原始消息不外泄
    assert.equal(r.body.error, "internal error");
    assert.ok(!JSON.stringify(r.body).includes("dsh bridge down"));
  } finally {
    setFleetDatabase(null);
  }
});

// 路由测试可能遗留 fake，防御性复位（同文件内后置兜底）
after(() => setFleetDatabase(null));
