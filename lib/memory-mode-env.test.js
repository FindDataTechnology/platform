import test from "node:test";
import assert from "node:assert/strict";
import { memoryModeEnvForRole, scopeForRole, loadScopeMap } from "./memory-scope.js";

const map = loadScopeMap();

test("memory mode env follows the role's declared axes", () => {
  const reviewer = memoryModeEnvForRole("tide-reviewer", {map, env: {}});
  assert.equal(reviewer.FD_MEMORY_MODE, "knowledge-curation");
  assert.equal(reviewer.FD_NOTIFICATION_PROFILE, "curator");
  assert.equal(reviewer.FD_KNOWLEDGE_PROFILE, "curator");
  assert.equal(reviewer.FD_MONITORING_ENABLED, "1");

  const disp = memoryModeEnvForRole("dispatcher", {map, env: {}}); // short form resolves
  assert.equal(disp.FD_MEMORY_MODE, "agent-work");
  assert.equal(disp.FD_NOTIFICATION_PROFILE, "standard");
});

test("unknown role and rollback switch inject nothing", () => {
  assert.deepEqual(memoryModeEnvForRole("tide-astronaut", {map, env: {}}), {
    FD_MEMORY_MODE: "agent-work",
    FD_NOTIFICATION_PROFILE: "standard",
    FD_KNOWLEDGE_PROFILE: "standard",
    FD_MONITORING_ENABLED: "1",
  });
  // ^ unknown role still gets the defaults (documented: defaults match pre-change behavior)
  assert.deepEqual(memoryModeEnvForRole("tide-reviewer", {map, env: {TIDE_MEMORY_SCOPE: "0"}}), {});
});

test("scopeForRole exposes the four preset axes with safe defaults", () => {
  const s = scopeForRole("tide-operator", {map, env: {}});
  assert.equal(s.memoryMode, "agent-work");
  assert.equal(s.notificationProfile, "operator");
  assert.equal(typeof s.monitoringEnabled, "boolean");
});
