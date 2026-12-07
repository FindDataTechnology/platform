// expose-role-state-to-facet 4.3: a linked fleet whose run domain IS reachable,
// but whose team block is absent / not-ready, MUST still mark every local post
// as role-unreadable (roleState=null, roleReadable=false, roleUnreadableReason=<reason>).
// The local row used to pass through untouched here; the frontend gate
// `roleReadable === undefined → null` then rendered "no role was established"
// instead of "role unreadable".
import { test } from "node:test";
import assert from "node:assert/strict";
import { overlayRunBlocks } from "../facet/fleets-routes.js";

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

test("res.ok but the run view exposes no team block → members marked unreadable", async () => {
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析"), post("l2", "复核", "l1")])] };
  const runClient = {
    read: async () => ({ ok: true, view: { blocks: [{ block: "decisions", state: "absent", absentReason: "no_open_decisions" }] } }),
  };
  const out = await overlayRunBlocks({ view, fleet: { ownerEmail: "o@x", sourcePackId: "p1" }, runClient });
  assert.equal(out.runDomain.linked, true);
  const members = out.blocks.find((b) => b.block === "team").data.members;
  for (const m of members) {
    assert.equal(m.roleReadable, false, "team block missing in run view ⇒ role unreadable");
    assert.equal(m.roleState, null);
    assert.equal(m.roleUnreadableReason, "run_team_unreadable");
  }
});

test("res.ok but team block absent/not-ready → reason carries the absent class", async () => {
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析")])] };
  const runClient = {
    read: async () => ({
      ok: true,
      view: { blocks: [{ block: "team", state: "absent", absentReason: "no_members" }] },
    }),
  };
  const out = await overlayRunBlocks({ view, fleet: { ownerEmail: "o@x", sourcePackId: "p1" }, runClient });
  const member = out.blocks.find((b) => b.block === "team").data.members[0];
  assert.equal(member.roleReadable, false);
  assert.equal(member.roleState, null);
  assert.equal(member.roleUnreadableReason, "run_team_no_members");
});

test("res.ok and team ready → readable role state still passes through, no reason stamped", async () => {
  const roleState = { genome: { packId: "P", version: 2 }, status: "producing", statusBasis: "目标产出为 1", organs: { charter: "c" } };
  const view = { surface: "platform", blocks: [localTeam([post("l1", "分析")])] };
  const runClient = {
    read: async () => ({
      ok: true,
      view: { blocks: [{ block: "team", state: "ready", data: { fleet: { id: "r1", state: "active" }, members: [{ id: "r1", title: "分析", status: "on_duty", roleState }], sampledAt: 2 } }] },
    }),
  };
  const out = await overlayRunBlocks({ view, fleet: { ownerEmail: "o@x", sourcePackId: "p1" }, runClient });
  const member = out.blocks.find((b) => b.block === "team").data.members[0];
  assert.equal(member.roleReadable, true);
  assert.equal(member.roleState, roleState);
  assert.equal(Object.hasOwn(member, "roleUnreadableReason"), false, "可读成员不得盖不可读原因");
});
