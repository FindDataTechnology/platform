// ephemeral-cell-expiry → claim release wiring (openspec: shared-agent-workspace D5).
// Verifies that releaseAllClaimsForCell releases all claims held by a given cellId.

import { test } from "node:test";
import assert from "node:assert/strict";
import { releaseAllClaimsForCell } from "../server/fleet-shared-workspace.js";

const TEST_BASE_URL = "http://test-workspace-service";

// Mock fetch that simulates the workspace service
function createMockFetch(claims, releaseResults) {
  let releaseIndex = 0;
  return async (url, opts = {}) => {
    const method = opts.method || "GET";
    // The client constructs URLs as ${base}${urlPath} where base = TEST_BASE_URL
    if (url === `${TEST_BASE_URL}/v1/claims` && method === "GET") {
      return {
        status: 200,
        json: async () => claims,
      };
    }
    if (url.startsWith(`${TEST_BASE_URL}/v1/tenants/`) && url.includes("/release/") && method === "POST") {
      const result = releaseResults[releaseIndex++] || { ok: true };
      return {
        status: result.ok ? 200 : 400,
        json: async () => ({ ok: result.ok }),
      };
    }
    return { status: 404, json: async () => ({}) };
  };
}

const testEnv = { WORKSPACE_SERVICE_URL: TEST_BASE_URL, WORKSPACE_SERVICE_TOKEN: "test-token" };

test("releaseAllClaimsForCell releases all claims for the given cellId", async () => {
  const claims = [
    { tenant: "t1", unit: "u1", holder: { owner: "cell:abc123:member1" }, state: "running", age: 100 },
    { tenant: "t1", unit: "u2", holder: { owner: "cell:abc123:member2" }, state: "running", age: 200 },
    { tenant: "t2", unit: "u3", holder: { owner: "cell:def456:member1" }, state: "running", age: 300 }, // different cell
    { tenant: "t1", unit: "u4", holder: { owner: "cell:abc123:member3" }, state: "stalled", age: 400 },
  ];
  const releaseResults = [
    { ok: true }, { ok: true }, { ok: true }, // for the 3 claims of cell abc123
  ];
  const mockFetch = createMockFetch(claims, releaseResults);

  const result = await releaseAllClaimsForCell("abc123", { env: testEnv, doFetch: mockFetch });

  assert.equal(result.ok, true);
  assert.equal(result.released, 3);
  assert.equal(result.total, 3);
});

test("releaseAllClaimsForCell handles no claims for cellId", async () => {
  const claims = [
    { tenant: "t1", unit: "u1", holder: { owner: "cell:def456:member1" }, state: "running", age: 100 },
  ];
  const mockFetch = createMockFetch(claims, []);

  const result = await releaseAllClaimsForCell("abc123", { env: testEnv, doFetch: mockFetch });

  assert.equal(result.ok, true);
  assert.equal(result.released, 0);
  assert.equal(result.total, 0);
});

test("releaseAllClaimsForCell handles claims query failure", async () => {
  const mockFetch = async (url) => {
    if (url === `${TEST_BASE_URL}/v1/claims`) {
      return { status: 500, json: async () => ({}) };
    }
    return { status: 404, json: async () => ({}) };
  };

  const result = await releaseAllClaimsForCell("abc123", { env: testEnv, doFetch: mockFetch });

  assert.equal(result.ok, false);
  assert.ok(result.error.includes("claims query failed"));
});

test("releaseAllClaimsForCell handles release failures gracefully", async () => {
  const claims = [
    { tenant: "t1", unit: "u1", holder: { owner: "cell:abc123:member1" }, state: "running", age: 100 },
    { tenant: "t1", unit: "u2", holder: { owner: "cell:abc123:member2" }, state: "running", age: 200 },
  ];
  const releaseResults = [
    { ok: true },
    { ok: false }, // second release fails
  ];
  const mockFetch = createMockFetch(claims, releaseResults);

  const result = await releaseAllClaimsForCell("abc123", { env: testEnv, doFetch: mockFetch });

  assert.equal(result.ok, true);
  assert.equal(result.released, 1);
  assert.equal(result.total, 2);
});

test("releaseAllClaimsForCell returns skipped when workspace service unconfigured", async () => {
  // No WORKSPACE_SERVICE_URL in env
  const result = await releaseAllClaimsForCell("abc123", { env: {} });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, true);
  assert.equal(result.reason, "workspace service unconfigured");
});
