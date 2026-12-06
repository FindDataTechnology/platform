// Fail-closed: linked fleet delete must NOT silently proceed when the run
// domain cannot confirm. The one exception is a POSITIVE "no such fleet" (the
// run domain looked and found nothing) or an unconfigured run domain — those
// mean nothing is running there. A resolver that is merely MISSING
// (`resolution_unavailable`) must refuse: that was the old silent-split bug.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRunBridgeClient } from "../facet/run-bridge-client.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = readFileSync(resolve(ROOT, "facet/fleets-routes.js"), "utf8");

test("linked fleet delete: only ok / no_run_domain_fleet / unconfigured proceed", () => {
  const deleteIdx = SOURCE.indexOf('router.delete("/:id"');
  assert.ok(deleteIdx > 0, "找不到 router.delete(\"/:id\")");
  const block = SOURCE.slice(deleteIdx, deleteIdx + 1200);
  assert.ok(/no_run_domain_fleet/.test(block) && /unconfigured/.test(block), "真查无/未配置应放行");
  assert.ok(/resolution_unavailable/.test(block), "解析端点缺失必须单独拒绝，不能当无实体");
  assert.ok(/409/.test(block), "无法确认时应拒绝，不是删本地");
});

test("run-bridge-client: missing resolver is resolution_unavailable, not no_run_domain_fleet", async () => {
  // 404 without the route's own code = the endpoint is not there.
  const bare = createRunBridgeClient({
    baseUrl: "http://run.invalid",
    token: "t",
    fetchImpl: async () => ({ status: 404, ok: false, json: async () => ({ error: "Not Found" }) }),
  });
  assert.equal((await bare.fetchRun({ ownerEmail: "o@x", packId: "p" })).status, "resolution_unavailable");
  assert.equal((await bare.deleteFleet({ ownerEmail: "o@x", packId: "p" })).status, "resolution_unavailable");

  // 404 WITH the code = the run domain positively has no such fleet.
  const coded = createRunBridgeClient({
    baseUrl: "http://run.invalid",
    token: "t",
    fetchImpl: async () => ({ status: 404, ok: false, json: async () => ({ code: "no_run_domain_fleet" }) }),
  });
  assert.equal((await coded.deleteFleet({ ownerEmail: "o@x", packId: "p" })).status, "no_run_domain_fleet");
});
