// Team a2a door: a reception post that is THIS cell's own persona.
//
// The owner's team is five persona posts (steward/scout/planner/strategist/
// scribe) and the caller is another machine through facet. Before this lane
// existed the door refused every such call with `reception_not_remote` because
// the only executor it had was a remote a2a turn. These tests pin the two
// lanes and the refusals that must survive.

import test from "node:test";
import assert from "node:assert/strict";
import { createTeamDispatch } from "../server/team-dispatch.js";

const quiet = { warn() {}, log() {} };

const fleet = { id: "fleet_1", ownerEmail: "owner@example.com" };
const members = [
  { id: "m_steward", title: "主理人", targetKind: "persona", targetId: "user.preset-4" },
  { id: "m_scout", title: "寻队官", targetKind: "persona", targetId: "user.preset-5" },
  { id: "m_remote", title: "远端岗", targetKind: "a2a", targetId: "agent-remote" },
];

const call = (dispatch, over = {}) =>
  dispatch({
    fleet,
    members,
    reception: members[0],
    text: "把今天的队况报一下",
    caller: { subject: "facet@remote" },
    callId: "call_1",
    ...over,
  });

test("persona reception runs the cell's own turn and returns its text", async () => {
  const seen = [];
  const dispatch = createTeamDispatch({
    ownerEmail: "owner@example.com",
    log: quiet,
    fleetDb: {},
    runLocalTurn: async (args) => {
      seen.push(args);
      return { ok: true, text: "队况：五岗齐，无降级。" };
    },
  });
  const out = await call(dispatch);
  assert.equal(out.text, "队况：五岗齐，无降级。");
  assert.deepEqual(seen, [
    { owner: "owner@example.com", fleetId: "fleet_1", memberId: "m_steward", text: "把今天的队况报一下" },
  ]);
});

test("a persona reception with no local executor is refused by name, not faked", async () => {
  const dispatch = createTeamDispatch({ ownerEmail: "owner@example.com", log: quiet, fleetDb: {} });
  await assert.rejects(call(dispatch), (err) => err.code === "reception_not_remote");
});

test("an unknown post kind is still refused by name", async () => {
  const dispatch = createTeamDispatch({
    ownerEmail: "owner@example.com",
    log: quiet,
    fleetDb: {},
    runLocalTurn: async () => ({ ok: true, text: "x" }),
  });
  const cronPost = { id: "m_cron", title: "定时岗", targetKind: "cron", targetId: "job-1" };
  await assert.rejects(call(dispatch, { members: [...members, cronPost], reception: cronPost }), (err) =>
    err.code === "reception_not_remote");
});

test("a failed local turn surfaces its own code", async () => {
  const dispatch = createTeamDispatch({
    ownerEmail: "owner@example.com",
    log: quiet,
    fleetDb: {},
    runLocalTurn: async () => ({ ok: false, status: 409, code: "preset_unavailable", error: "cannot compose 主理人" }),
  });
  await assert.rejects(call(dispatch), (err) => err.code === "preset_unavailable" && /cannot compose/.test(err.message));
});

test("an a2a reception still goes out through the remote turn executor", async () => {
  const sent = [];
  const dispatch = createTeamDispatch({
    ownerEmail: "owner@example.com",
    log: quiet,
    fleetDb: {},
    getEntry: () => ({ mode: "a2a", url: "http://runner:8101/" }),
    runTurn: async (url, prompt, opts) => {
      sent.push({ url, prompt, depth: opts.depth });
      return { text: "remote answer" };
    },
    runLocalTurn: async () => {
      throw new Error("must not be used for an a2a reception");
    },
  });
  const out = await call(dispatch, { reception: members[2] });
  assert.equal(out.text, "remote answer");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, "http://runner:8101/");
});

test("a reception that is not a member of this team is no_reception", async () => {
  const dispatch = createTeamDispatch({
    ownerEmail: "owner@example.com",
    log: quiet,
    fleetDb: {},
    runLocalTurn: async () => ({ ok: true, text: "x" }),
  });
  await assert.rejects(
    call(dispatch, { reception: { id: "m_foreign", title: "别队岗", targetKind: "persona" } }),
    (err) => err.code === "no_reception",
  );
});
