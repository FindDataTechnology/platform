import test from "node:test";
import assert from "node:assert/strict";
import { runTool } from "./notify-mcp.js";

// Driver seam: the runtime bridge is exercised in lib/notify-mcp-tool.test.js;
// here we pin the MCP child's tool surface and the identity discipline.
function fakeDriver() {
  const calls = [];
  return {
    calls,
    factory: ({ownerEmail}) => ({
      list: async (args) => { calls.push(["list", ownerEmail, args]); return {notifications: [], unread: 0}; },
      act: async (args) => { calls.push(["act", ownerEmail, args]); return {ok: true}; },
      notify: async (args) => { calls.push(["notify", ownerEmail, args]); return {deliveryId: "dlv-1", eventId: "evt-1", accepted: true, routed: {channels: ["inbox"], source: "preset"}, delivery: []}; },
    }),
  };
}

test("memory_notify is on the MCP child's tool surface", async () => {
  const { TOOLS, createServer } = await import("./notify-mcp.js");
  assert.ok(TOOLS.some((t) => t.name === "memory_notify"));
  const tool = TOOLS.find((t) => t.name === "memory_notify");
  assert.deepEqual(tool.inputSchema.required, ["event", "payload"]);
  assert.ok(createServer);
});

test("memory_notify routes through the injected owner identity", async () => {
  const fake = fakeDriver();
  const out = await runTool({
    name: "memory_notify",
    args: {event: "task.completed", payload: {taskId: "t1", summary: "done"}},
    identity: {ownerEmail: "owner@test", origin: "http://x"},
    driverFactory: fake.factory,
  });
  const body = JSON.parse(out.content[0].text);
  assert.equal(body.deliveryId, "dlv-1");
  assert.deepEqual(fake.calls[0][0], "notify");
  assert.equal(fake.calls[0][1], "owner@test");
});

test("memory_notify without identity fails loudly", async () => {
  const fake = fakeDriver();
  const out = await runTool({
    name: "memory_notify",
    args: {event: "task.completed", payload: {}},
    identity: {ownerEmail: null, origin: "http://x"},
    driverFactory: fake.factory,
  });
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /no owner identity/);
});
