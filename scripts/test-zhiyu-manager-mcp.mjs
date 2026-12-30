// Zhiyu manager MCP — proposal builders are the write-free core
// (openspec: copilot-per-surface). These tests pin the confirmation contract:
// every proposal carries a method/path/body the browser can execute against the
// SAME REST a human form uses, and no builder performs I/O.

import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith(".") && !/\.[cm]?[jt]s$/.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context);
      }
      throw err;
    }
  },
});

const { proposalCreateRoom, proposalInvite, proposalUpdateRoom, proposalEndRoom, zhiyuBase, zhiyuIdentity } =
  await import("../server/zhiyu-manager-mcp.js");
const { parseZhiyuProposal, isZhiyuProposalTool } = await import("../web/src/lib/zhiyu-proposal.ts");

test("create-room proposal targets the human REST with the drafted values", () => {
  const { proposal } = proposalCreateRoom({ title: " 法务小组 ", replyCap: 3, dailyBudgetTurns: 40 });
  assert.equal(proposal.kind, "zhiyu.room.create");
  assert.equal(proposal.confirm.method, "POST");
  assert.equal(proposal.confirm.path, "/api/zhiyu/rooms");
  assert.deepEqual(proposal.confirm.body, { title: "法务小组", replyCap: 3, dailyBudgetTurns: 40 });
  assert.ok(proposal.fields.some((f) => f.label === "回复上限" && f.value === "3"));
});

test("invite/update/end encode their verb and room id", () => {
  const inv = proposalInvite({ roomId: "r/1", kind: "agent", ref: "p:a" }).proposal;
  assert.equal(inv.confirm.method, "POST");
  assert.equal(inv.confirm.path, "/api/zhiyu/rooms/r%2F1/invites");
  assert.equal(inv.confirm.body.historyGrant, undefined, "default history grant stays server-side");

  const upd = proposalUpdateRoom({ roomId: "r1", replyCap: null }).proposal;
  assert.equal(upd.confirm.method, "PATCH");
  assert.equal(upd.confirm.body.replyCap, null, "null means deployment default");

  const end = proposalEndRoom({ roomId: "r1" }).proposal;
  assert.equal(end.confirm.path, "/api/zhiyu/rooms/r1/end");
});

test("configuration comes from the cell env, never a hardcoded origin", () => {
  assert.equal(zhiyuBase({ GATEWAY_INTERNAL_URL: "http://gw:3080/" }), "http://gw:3080");
  assert.equal(zhiyuBase({ GATEWAY_PORT: "4000" }), "http://127.0.0.1:4000");
  assert.deepEqual(zhiyuIdentity({ CELL_GATEWAY_SECRET: "s", CELL_USER_EMAIL: " A@B " }), { secret: "s", actor: "a@b" });
});

test("the client parses all three real arrival shapes", () => {
  const built = proposalCreateRoom({ title: "T" });
  const asText = [{ type: "text", text: JSON.stringify(built) }];
  for (const shape of [built, JSON.stringify(built), { content: asText }, asText]) {
    const parsed = parseZhiyuProposal(shape);
    assert.equal(parsed?.kind, "zhiyu.room.create", `shape ${JSON.stringify(shape).slice(0, 30)}`);
    assert.equal(parsed?.confirm.path, "/api/zhiyu/rooms");
  }
  assert.equal(parseZhiyuProposal({ content: [{ type: "text", text: "not json" }] }), null);
});

test("ToolBlock dispatch matches the real wire tool name", () => {
  assert.equal(isZhiyuProposalTool("mcp__zhiyu-manager__zhiyu_propose_create_room"), true);
  assert.equal(isZhiyuProposalTool("mcp__zhiyu-manager__zhiyu_propose_invite"), true);
  assert.equal(isZhiyuProposalTool("mcp__zhiyu-manager__zhiyu_rooms_read"), false);
  assert.equal(isZhiyuProposalTool("mcp__actions__propose_action"), false);
});
