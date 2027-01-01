// The routing preference needs a writer, or the capability ships dark
// (harness-skill-router: `setSkillRouterEnabled` had no caller). This pins the
// new ws door through the real connection path, in the style of test-mp-demo.
//
//   node --test scripts/test-skill-router-door.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const base = mkdtempSync(path.join(os.tmpdir(), "sr-door-"));
process.env.PLATFORM_DATA_DIR = base;

const db = await import("../db.js");
await db.initDb();
const { attachWebSocket } = await import("../server/ws.js");

function harness() {
  const replies = [];
  const ctx = {
    server: new EventEmitter(),
    wss: new EventEmitter(),
    clients: new Set(),
    authMode: "forward_auth",
    ready: { dsh: true },
    currentAgentId: "local",
    dshSessionId: null,
    runtimeModel: null,
    getPermissionPresets: async () => ({ options: [], current: null }),
    switchableAgents: () => [],
    sessionScopeFor: () => undefined,
    planMessage: () => ({ type: "plan", steps: [] }),
    broadcast: () => {},
    sendToViewers: () => {},
    finishTurn: () => {},
  };
  attachWebSocket(ctx);
  const ws = new EventEmitter();
  ws.readyState = 1;
  ws.OPEN = 1;
  ws.send = (raw) => replies.push(JSON.parse(raw));
  ctx.wss.emit("connection", ws, {
    headers: { "x-forwarded-email": "route-test@example.com", "x-forwarded-groups": "" },
  });
  const send = (obj) => ws.emit("message", Buffer.from(JSON.stringify(obj)));
  const waitFor = async (pred) => {
    for (let i = 0; i < 60; i += 1) {
      const hit = replies.find(pred);
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 10));
    }
    return null;
  };
  return { send, waitFor };
}

test("set_skill_router turns routing on and reports the stored state", async () => {
  const h = harness();
  h.send({ type: "set_skill_router", enabled: true, direct: ["keep-direct"] });
  const reply = await h.waitFor((m) => m.type === "skill_router");
  assert.ok(reply, "a skill_router reply is expected");
  assert.equal(reply.router.enabled, true);
  assert.deepEqual(reply.router.direct, ["keep-direct"]);
  assert.equal(db.getSkillRouterEnabled(), true);
  assert.deepEqual(db.getSkillDirectOverrides(), ["keep-direct"]);
});

test("set_skill_router turns routing off again (preference row removed)", async () => {
  const h = harness();
  h.send({ type: "set_skill_router", enabled: false, direct: [] });
  const reply = await h.waitFor((m) => m.type === "skill_router" && m.router.enabled === false);
  assert.ok(reply);
  assert.equal(db.getSkillRouterEnabled(), false);
  assert.deepEqual(db.getSkillDirectOverrides(), []);
});