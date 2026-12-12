// Fail-closed: linked fleet delete must NOT silently proceed when the run
// domain does not CONFIRM the delete.
//
// Old behavior: ``unconfigured / no_run_domain_fleet / ok → continue local delete``
// silently deleted the local record while the run domain kept active.
// Fix: only ``ok`` proceeds; all other statuses return 409 + code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRunBridgeClient } from "../facet/run-bridge-client.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = readFileSync(resolve(ROOT, "facet/fleets-routes.js"), "utf8");
const ENV = { baseUrl: "http://rd", token: "t" };

function res(status, body) {
  return { status, ok: status >= 200 && status < 300, json: () => Promise.resolve(body) };
}

test("linked fleet delete: only ok proceeds, non-ok returns 409 run_domain_unavailable", () => {
  // Find the delete handler for /:id
  const deleteIdx = SOURCE.indexOf('router.delete("/:id"');
  assert.ok(deleteIdx > 0, "找不到 router.delete(\"/:id\")");

  const block = SOURCE.slice(deleteIdx, deleteIdx + 800);
  // Must NOT have the old "continue local delete" comment
  assert.ok(
    !block.includes("unconfigured / no_run_domain_fleet / ok → continue local delete"),
    "仍有旧的 fail-open 注释（应已改为 fail-closed）",
  );
  // Must have the 409 fail-closed guard
  assert.ok(
    /result\.status\s*!==\s*"ok"/.test(block),
    "缺少 result.status !== \"ok\" 的 fail-closed 判据",
  );
  assert.ok(
    /409/.test(block) && /run_domain_unavailable/.test(block),
    "非 ok 状态应返回 409 + code run_domain_unavailable",
  );
});

// ── Behavioral (production factory) ───────────────────────────────────────────
// The crux of "解析不可用不放行": a 404 on the resolution endpoint WITHOUT the
// explicit code means the endpoint is missing (route/deploy mismatch), NOT
// "the run domain looked and found no such fleet". The two must not collapse.

function deleteFetch({ runRes, deleteRes = res(200, {}) }) {
  const calls = [];
  const fetchImpl = (url, opt = {}) => {
    calls.push({ url, method: opt.method ?? "GET" });
    if (url.includes("/api/fleet-bridge/run")) return Promise.resolve(runRes);
    return Promise.resolve(deleteRes);
  };
  return { calls, fetchImpl };
}

test("resolution endpoint 404 无 code → resolution_unavailable，且不发起 DELETE", async () => {
  const { calls, fetchImpl } = deleteFetch({ runRes: res(404, { error: "not found" }) });
  const c = createRunBridgeClient({ ...ENV, fetchImpl });
  const r = await c.deleteFleet({ ownerEmail: "o@x", packId: "p" });
  assert.equal(r.status, "resolution_unavailable");
  assert.equal(calls.filter((x) => x.method === "DELETE").length, 0, "解析不可用时不得发 DELETE");
});

test("resolution endpoint 404 带 code:no_run_domain_fleet → no_run_domain_fleet（真查无，依然不 DELETE）", async () => {
  const { calls, fetchImpl } = deleteFetch({ runRes: res(404, { code: "no_run_domain_fleet" }) });
  const c = createRunBridgeClient({ ...ENV, fetchImpl });
  const r = await c.deleteFleet({ ownerEmail: "o@x", packId: "p" });
  assert.equal(r.status, "no_run_domain_fleet");
  assert.equal(calls.filter((x) => x.method === "DELETE").length, 0);
});

test("resolution ok? linked:false → no_run_domain_fleet（200 但未链接）", async () => {
  const { calls, fetchImpl } = deleteFetch({ runRes: res(200, { linked: false }) });
  const c = createRunBridgeClient({ ...ENV, fetchImpl });
  const r = await c.deleteFleet({ ownerEmail: "o@x", packId: "p" });
  assert.equal(r.status, "no_run_domain_fleet");
  assert.equal(calls.filter((x) => x.method === "DELETE").length, 0);
});

test("解析 ok + DELETE 500 → error（运行域拒绝，不放行）", async () => {
  const { fetchImpl } = deleteFetch({
    runRes: res(200, { linked: true, fleetId: "F1" }),
    deleteRes: res(500, { error: "boom" }),
  });
  const c = createRunBridgeClient({ ...ENV, fetchImpl });
  const r = await c.deleteFleet({ ownerEmail: "o@x", packId: "p" });
  assert.equal(r.status, "error");
  assert.equal(r.code, "server_error");
});

test("解析 ok + DELETE 200 → ok（唯一放行路径）", async () => {
  const { calls, fetchImpl } = deleteFetch({ runRes: res(200, { linked: true, fleetId: "F1" }) });
  const c = createRunBridgeClient({ ...ENV, fetchImpl });
  const r = await c.deleteFleet({ ownerEmail: "o@x", packId: "p" });
  assert.equal(r.status, "ok");
  assert.ok(calls.some((x) => x.method === "DELETE" && x.url.endsWith("/api/fleets/F1")));
});

test("未配置 → unconfigured，零请求", async () => {
  let called = 0;
  const c = createRunBridgeClient({ baseUrl: "", token: "", fetchImpl: () => { called++; return Promise.resolve(res(200, {})); } });
  const r = await c.deleteFleet({ ownerEmail: "o@x", packId: "p" });
  assert.equal(r.status, "unconfigured");
  assert.equal(called, 0);
});
