// facet-agui-run-and-review — the gateway's fleet service door: token first,
// owner names a RUNNING cell (no default), unconfigured/cold are honest 5xx.
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideFleetServiceDoor, FLEET_SERVICE_PATH_RE } from "../gateway/fleet-service-door.js";

const cells = [{ user: "a@x", state: "running", port: 4001 }, { user: "b@x", state: "cold", port: 4002 }];

test("path regex matches the four service shapes only", () => {
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleet-bridge/stream"));
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleets/F1/decisions/D1/approve"));
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleets/F1/start"));
  assert.ok(FLEET_SERVICE_PATH_RE.test("/api/fleets/F1"));
  assert.ok(!FLEET_SERVICE_PATH_RE.test("/api/fleets/F1/members"));
  assert.ok(!FLEET_SERVICE_PATH_RE.test("/api/fleets"));
});

test("unconfigured → 503; bad token → 401; missing owner → 400", () => {
  assert.equal(decideFleetServiceDoor({ configuredToken: "", token: "t", owner: "a@x", runningCells: cells }).status, 503);
  assert.equal(decideFleetServiceDoor({ configuredToken: "tok", token: "wrong", owner: "a@x", runningCells: cells }).status, 401);
  assert.equal(decideFleetServiceDoor({ configuredToken: "tok", token: "tok", owner: "", runningCells: cells }).status, 400);
});

test("valid token + running owner cell → 200 with that cell; cold/no cell → 503", () => {
  const ok = decideFleetServiceDoor({ configuredToken: "tok", token: "tok", owner: "A@X", runningCells: cells });
  assert.equal(ok.status, 200);
  assert.equal(ok.owner, "a@x");
  assert.equal(ok.cell.port, 4001);
  assert.equal(decideFleetServiceDoor({ configuredToken: "tok", token: "tok", owner: "b@x", runningCells: cells }).status, 503);
  assert.equal(decideFleetServiceDoor({ configuredToken: "tok", token: "tok", owner: "z@x", runningCells: cells }).status, 503);
});
