// FACET multi-machine client tests (mobile-clients): the fake transport
// stands in for a FACET deployment and pins URL, method, bearer and body of
// every call the phone makes, plus the error codes the screen renders.

import test from "node:test";
import assert from "node:assert/strict";
import {
  FACET_DEFAULT_BASE,
  FacetMobileError,
  createFacetMobileClient,
  facetErrorCode,
  isTerminalTaskState,
  normalizeFacetBase,
} from "../src/lib/facet-mobile.ts";

function fakeServer(handler) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", headers: init?.headers ?? {}, body: init?.body ? JSON.parse(init.body) : null });
    const [status, body] = await handler(calls.at(-1));
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  return { calls, client: createFacetMobileClient({ baseUrl: "https://facet.example.com/", token: "app-token", fetchImpl }) };
}

test("normalizeFacetBase trims whitespace and trailing slashes", () => {
  assert.equal(normalizeFacetBase(" https://facet.example.com/// "), "https://facet.example.com");
  assert.equal(normalizeFacetBase(""), "");
  assert.equal(normalizeFacetBase(null), "");
  assert.equal(FACET_DEFAULT_BASE, "https://facet.finddatatech.cloud");
});

test("machines + projects read with the paired app bearer", async () => {
  const { calls, client } = fakeServer((c) => {
    if (c.url.endsWith("/api/facet/mobile/machines")) {
      return [
        200,
        {
          ok: true,
          machines: [
            { node: "win-xinru2", status: "online", harness: "doubao-cdp", projects: ["facet"], currentTask: { id: "m-1", project: "facet" } },
          ],
        },
      ];
    }
    return [200, { ok: true, projects: [{ project: "facet", hosted: true, online: true, machines: [{ node: "win-xinru2", status: "online", harness: "doubao-cdp" }], recent: [] }] }];
  });

  const m = await client.machines();
  assert.equal(m.machines.length, 1);
  assert.equal(m.machines[0].node, "win-xinru2");
  assert.equal(calls[0].url, "https://facet.example.com/api/facet/mobile/machines");
  assert.equal(calls[0].headers.authorization, "Bearer app-token");

  const p = await client.projects();
  assert.equal(p.projects[0].project, "facet");
  assert.equal(calls[1].url, "https://facet.example.com/api/facet/mobile/projects");
});

test("work posts project + prompt as JSON and returns task/node/harness", async () => {
  const { calls, client } = fakeServer(() => [201, { ok: true, taskId: "m-9", project: "facet", node: "win-fdwire", harness: "marvis-cdp", task: { id: "m-9", title: "check git status", state: "pending" } }]);
  const out = await client.work({ project: " facet ", prompt: " check git status " });
  assert.equal(out.taskId, "m-9");
  assert.equal(out.node, "win-fdwire");
  assert.equal(out.harness, "marvis-cdp");
  assert.equal(calls[0].method, "POST");
  assert.equal(calls[0].url, "https://facet.example.com/api/facet/mobile/work");
  assert.equal(calls[0].headers["content-type"], "application/json");
  assert.deepEqual(calls[0].body, { project: "facet", prompt: "check git status" });
});

test("tasks list encodes the project filter; detail and cancel hit the task path", async () => {
  const { calls, client } = fakeServer((c) => {
    if (c.method === "POST" && c.url.endsWith("/cancel")) return [200, { ok: true, task: { id: "m 9", state: "abandoned" } }];
    if (c.url.endsWith("/api/facet/mobile/work?project=fd%20wire")) return [200, { ok: true, tasks: [{ id: "m-1", state: "committed" }] }];
    return [200, { ok: true, task: { id: "m 9", state: "working" }, output: "all tests passed" }];
  });
  const list = await client.tasks("fd wire");
  assert.equal(list.tasks[0].id, "m-1");
  assert.equal(calls[0].url, "https://facet.example.com/api/facet/mobile/work?project=fd%20wire");

  const detail = await client.task("m 9");
  assert.equal(detail.output, "all tests passed");
  assert.equal(calls[1].url, "https://facet.example.com/api/facet/mobile/work/m%209");

  const cancelled = await client.cancel("m 9");
  assert.equal(cancelled.task.state, "abandoned");
  assert.equal(calls[2].url, "https://facet.example.com/api/facet/mobile/work/m%209/cancel");
  assert.equal(calls[2].method, "POST");

  const noOutput = { ...(await (async () => {
    const s = fakeServer(() => [200, { ok: true, task: { id: "m-2", state: "pending" }, output: null }]);
    return s.client.task("m-2");
  })()) };
  assert.equal(noOutput.output, null);
});

test("errors map to stable screen codes (401, facet code, unreachable, missing base)", async () => {
  const unauthorized = fakeServer(() => [401, { ok: false, error: "Authentication required" }]);
  await assert.rejects(() => unauthorized.client.machines(), (err) => err instanceof FacetMobileError && err.code === "unauthorized" && facetErrorCode(err) === "unauthorized");

  const unhosted = fakeServer(() => [409, { ok: false, code: "project_unhosted", error: "no node hosts project 'x'" }]);
  await assert.rejects(() => unhosted.client.work({ project: "x", prompt: "y" }), (err) => err.code === "project_unhosted" && facetErrorCode(err) === "project_unhosted");

  const offline = fakeServer(() => [409, { ok: false, code: "project_node_offline", error: "offline" }]);
  await assert.rejects(() => offline.client.work({ project: "x", prompt: "y" }), (err) => facetErrorCode(err) === "project_node_offline");

  const unreachable = createFacetMobileClient({ baseUrl: "https://facet.example.com", token: "t", fetchImpl: async () => { throw new Error("network down"); } });
  await assert.rejects(() => unreachable.machines(), (err) => err.code === "unreachable" && facetErrorCode(err) === "unreachable");

  const noBase = createFacetMobileClient({ baseUrl: "  ", token: "t", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({}) }) });
  await assert.rejects(() => noBase.machines(), (err) => err.code === "no_base" && facetErrorCode(err) === "no_base");

  const notFound = fakeServer(() => [404, { ok: false, code: "NO_TASK", error: "no work task 'x'" }]);
  await assert.rejects(() => notFound.client.task("x"), (err) => facetErrorCode(err) === "no_task");

  assert.equal(facetErrorCode(new Error("boom")), "unknown");
});

test("terminal task states never offer cancel", () => {
  for (const s of ["committed", "predicate_failed", "abandoned", "not_executed"]) assert.equal(isTerminalTaskState(s), true, s);
  for (const s of ["pending", "leased", "working", "produced", undefined]) assert.equal(isTerminalTaskState(s), false, String(s));
});