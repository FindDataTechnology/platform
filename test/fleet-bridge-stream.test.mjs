// facet-agui-run-and-review — the run-domain AG-UI lifecycle stream maps cell
// broadcasts to AG-UI frames, and its vocabulary is the one the seat translator
// understands (parity, opposite direction).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { toAgui } from "../server/routes/fleet-bridge.js";
import { translateAguiEvent } from "../gateway/zhiyu/agui-room-bridge.js";

test("turn lifecycle → AG-UI run events, member-tagged", () => {
  assert.equal(toAgui({ type: "fleet_turn_started", memberId: "m1", runId: "r1" }).type, "RUN_STARTED");
  const done = toAgui({ type: "fleet_turn_ended", memberId: "m1", status: "ok" });
  assert.equal(done.type, "RUN_FINISHED");
  assert.equal(done.outcome.type, "success");
  assert.equal(done.memberId, "m1");
  assert.equal(toAgui({ type: "fleet_turn_ended", memberId: "m1", status: "failed" }).type, "RUN_ERROR");
});

test("ignores non-lifecycle broadcasts", () => {
  assert.equal(toAgui({ type: "fleet_run_updated" }), null);
  assert.equal(toAgui({ type: "text", delta: "x" }), null);
  assert.equal(toAgui(null), null);
});

test("emitted vocabulary is what the seat translator understands", () => {
  for (const ev of [{ type: "RUN_STARTED" }, { type: "RUN_FINISHED", outcome: { type: "success" } }, { type: "RUN_ERROR", message: "x" }]) {
    assert.ok(translateAguiEvent(ev, { memberId: "m", display: "M" }).length > 0, ev.type);
  }
});

test("bridge module is read-only — no write verbs registered", () => {
  const src = readFileSync(new URL("../server/routes/fleet-bridge.js", import.meta.url), "utf8");
  for (const verb of [".post(", ".put(", ".patch(", ".delete("]) assert.ok(!src.includes(verb), `must not register ${verb}`);
  assert.ok(src.includes('app.get("/api/fleet-bridge/stream"'));
});
