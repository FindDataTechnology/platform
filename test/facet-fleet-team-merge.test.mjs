// merge-member-status-into-linked-console — the linked team's POST STATUS must
// come from the run domain while the ORGANIZATION fields stay local, and an
// unlinked / unreadable team must never render as a healthy roster.
//
// Red-before anchors:
//   · team was not in the overlay at all: every post read "no executor"
//   · unreachable run domain fell back to the local `state`
//   · an unmatched post silently kept the local status (no alignment marker)
import { test } from "node:test";
import assert from "node:assert/strict";
import { alignMember, mergeTeamBlock, overlayRunBlocks } from "../facet/fleets-routes.js";

const localTeam = (members) => ({
  block: "team",
  state: "ready",
  data: {
    fleet: { id: "f1", name: "T", state: "active" },
    statusCounts: { no_executor: members.length },
    members,
    sampledAt: 1,
  },
});
const runTeam = (members) => ({
  block: "team",
  state: "ready",
  data: {
    fleet: { id: "rf1", name: "T", state: "paused" },
    statusCounts: {},
    members,
    sampledAt: 2,
  },
});
const post = (id, title, parentId = null) => ({
  id,
  title,
  parentId,
  targetKind: "persona",
  status: "no_executor",
  statusReason: "no_executor_attached",
  kpiSlots: [{ key: "k", label: "K" }],
  cadence: { cron: "0 9 * * *" },
  origin: "source",
  latestReportAt: null,
});

test("align: unique title wins; duplicate title is scoped by parent title; else unaligned", () => {
  const run = [
    { id: "r1", title: "分析" },
    { id: "r2", title: "复核", parentId: "r1" },
    { id: "r3", title: "复核", parentId: "rX" },
  ];
  assert.equal(alignMember({ title: "分析" }, run, new Map()).by, "title");
  const locals = new Map([["lp", { id: "lp", title: "分析" }]]);
  assert.equal(alignMember({ title: "复核", parentId: "lp" }, run, locals).by, "title+parent");
  assert.equal(alignMember({ title: "无人" }, run, locals).member, null);
});

test("align: template ref is the stable key — matches a retitled post; falls back to title without ref", () => {
  const run = [
    { id: "r1", title: "高级分析师", ref: "tpl.analyst", status: "on_duty" },
    { id: "r2", title: "复核", ref: "tpl.review", status: "paused" },
  ];
  // Local title differs from the run title, but the shared template ref pins the same post.
  const byRef = alignMember({ title: "分析", ref: "tpl.analyst" }, run, new Map());
  assert.equal(byRef.by, "ref");
  assert.equal(byRef.member.id, "r1");
  assert.equal(byRef.member.status, "on_duty");
  // No ref on the local post → the title path is unchanged.
  assert.equal(alignMember({ title: "复核" }, run, new Map()).by, "title");
});

test("merge: runtime fields from run domain, org fields stay local, counts recomputed", () => {
  const local = localTeam([
    post("l1", "分析"),
    post("l2", "复核", "l1"),
    post("l3", "本地独有"),
  ]);
  const run = runTeam([
    { id: "r1", title: "分析", status: "on_duty", statusReason: null, latestReportAt: 99, missedRounds: 0, skippedRounds: 1 },
    // duplicate title, run parent title is 分析 → scoped match to l2
    { id: "r2", title: "复核", parentId: "r1", status: "missing", missedRounds: 3 },
    { id: "r3", title: "复核", parentId: "rX", status: "paused" },
    { id: "r9", title: "只在运行域", status: "paused" },
  ]);
  const merged = mergeTeamBlock({ localTeam: local, runTeam: run });
  const byId = new Map(merged.data.members.map((m) => [m.id, m]));
  assert.equal(byId.get("l1").status, "on_duty", "运行状态覆盖本域");
  assert.deepEqual(byId.get("l1").kpiSlots, [{ key: "k", label: "K" }], "组织字段保留本域");
  assert.equal(byId.get("l1").alignment.by, "title");
  assert.equal(byId.get("l2").alignment.by, "title+parent", "父岗消歧");
  assert.equal(byId.get("l2").status, "missing");
  // No run counterpart: cannot know the runtime state → unreadable, not "fine".
  assert.equal(byId.get("l3").status, "run_unreadable");
  assert.equal(byId.get("l3").alignment.by, "unaligned");
  assert.ok(byId.get("r9"), "运行域独有的岗不静默丢弃");
  assert.equal(merged.data.executorAttached, true);
  assert.equal(merged.data.statusCounts.on_duty, 1);
  assert.equal(merged.data.statusCounts.missing, 1);
});

test("overlay: linked → run team merged and run state exposed", async () => {
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析")]), { block: "decisions", state: "absent" }] };
  const runClient = { read: async () => ({ ok: true, view: { blocks: [runTeam([{ id: "r1", title: "分析", status: "on_duty" }])] } }) };
  const out = await overlayRunBlocks({ view, fleet: { ownerEmail: "o@x", sourcePackId: "p1" }, runClient });
  assert.equal(out.runDomain.linked, true);
  assert.equal(out.runDomain.state, "paused");
  assert.equal(out.blocks.find((b) => b.block === "team").data.members[0].status, "on_duty");
});

test("overlay negative: run unreachable → run_unreadable, never the local state", async () => {
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析")])] };
  const runClient = { read: async () => ({ ok: false, reason: "unreachable" }) };
  const out = await overlayRunBlocks({ view, fleet: { ownerEmail: "o@x", sourcePackId: "p1" }, runClient });
  const team = out.blocks.find((b) => b.block === "team");
  assert.equal(out.runDomain.linked, false);
  assert.equal(out.runDomain.linkedCandidate, true);
  assert.equal(out.runDomain.state, null, "不得用本域 state 冒充运行态");
  assert.equal(team.data.members[0].status, "run_unreadable");
  assert.equal(team.data.executorAttached, false);
});

test("overlay negative: genuinely unlinked (no source pack) → no_executor", async () => {
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析")])] };
  const runClient = { read: async () => ({ ok: false, reason: "no_fleet" }) };
  const out = await overlayRunBlocks({ view, fleet: { ownerEmail: "o@x", sourcePackId: null }, runClient });
  const team = out.blocks.find((b) => b.block === "team");
  assert.equal(out.runDomain.linkedCandidate, false);
  assert.equal(team.data.members[0].status, "no_executor");
});

// expose-role-state-to-facet 2.1: role state is a run-domain fact. A readable
// run member carries it; a member that cannot be read MUST be marked unreadable
// (never an empty role that reads as "no role was ever established").
test("merge: role summary rides with the run member; unaligned is explicitly unreadable", () => {
  const roleState = { genome: { packId: "P", version: 2 }, status: "idle", statusBasis: "目标产出为 0", organs: { charter: "c" } };
  const local = localTeam([post("l1", "分析"), post("l2", "复核")]);
  const run = runTeam([
    { id: "r1", title: "分析", status: "on_duty", roleState },
    { id: "r9", title: "只在运行域", status: "paused", roleState: null },
  ]);
  const merged = mergeTeamBlock({ localTeam: local, runTeam: run });
  const byId = new Map(merged.data.members.map((m) => [m.id, m]));
  assert.equal(byId.get("l1").roleReadable, true);
  assert.equal(byId.get("l1").roleState, roleState, "运行域角色摘要原样回映，不丢三态与判定依据");
  assert.equal(byId.get("l2").roleReadable, false, "对齐失败 ⇒ 角色不可读");
  assert.equal(byId.get("l2").roleState, null);
  assert.equal(byId.get("l2").roleUnreadableReason, "member_unaligned");
  assert.equal(byId.get("r9").roleReadable, true, "运行域独有的岗带出『未建角色』而不是不可读");
  assert.equal(byId.get("r9").roleState, null);
});

test("overlay: linked but run unreadable → role unreadable; unlinked → no role claim", async () => {
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析")])] };
  const linked = await overlayRunBlocks({
    view: { ...view, blocks: [...view.blocks] },
    fleet: { ownerEmail: "o@x", sourcePackId: "p1" },
    runClient: { read: async () => ({ ok: false, reason: "unreachable" }) },
  });
  const member = linked.blocks.find((b) => b.block === "team").data.members[0];
  assert.equal(member.roleReadable, false);
  assert.equal(member.roleState, null);
  assert.equal(member.roleUnreadableReason, "run_domain_unreachable");

  const unlinked = await overlayRunBlocks({
    view: { ...view, blocks: [...view.blocks] },
    fleet: { ownerEmail: "o@x", sourcePackId: null },
    runClient: { read: async () => ({ ok: false, reason: "no_fleet" }) },
  });
  const own = unlinked.blocks.find((b) => b.block === "team").data.members[0];
  assert.equal(Object.hasOwn(own, "roleReadable"), false, "未链接的团队不冒充读过角色状态");
});
