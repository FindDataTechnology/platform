// FACET multi-machine client tests (mini-program, mobile-clients): a fake
// transport records each gateway call (path, method, body) and returns the
// FACET response shapes; pins paths, project filter encoding, error codes.

import test from "node:test";
import assert from "node:assert/strict";
import {
  FacetMobileError,
  createFacetMobileClient,
  facetErrorCode,
  isTerminalTaskState,
} from "./facet-mobile.ts";

function fakeTransport(handler) {
  const calls = [];
  const transport = async (path, init) => {
    calls.push({ path, method: init?.method ?? "GET", body: init?.body });
    const [status, data] = await handler(calls.at(-1));
    return { status, data };
  };
  return { calls, client: createFacetMobileClient(transport) };
}

test("machines and projects read through the gateway facet-mobile prefix", async () => {
  const { calls, client } = fakeTransport((c) => {
    if (c.path === "/api/facet/mobile/machines") {
      return [
        200,
        { ok: true, machines: [{ node: "win-xinru2", status: "online", harness: "doubao-cdp", projects: ["facet"] }] },
      ];
    }
    return [200, { ok: true, projects: [{ project: "facet", hosted: true, online: true, machines: [], recent: [] }] }];
  });
  const m = await client.machines();
  assert.equal(m.machines[0].node, "win-xinru2");
  assert.equal(calls[0].path, "/api/facet/mobile/machines");
  const p = await client.projects();
  assert.equal(p.projects[0].project, "facet");
  assert.equal(calls[1].path, "/api/facet/mobile/projects");
});

test("work posts project + prompt and returns the chosen node", async () => {
  const { calls, client } = fakeTransport(() => [
    201,
    { ok: true, taskId: "m-7", node: "win-fdwire", harness: "marvis-cdp", task: { id: "m-7", title: "run tests", state: "pending" } },
  ]);
  const out = await client.work({ project: " fdwire ", prompt: " run tests " });
  assert.equal(out.taskId, "m-7");
  assert.equal(out.node, "win-fdwire");
  assert.equal(out.harness, "marvis-cdp");
  assert.equal(calls[0].path, "/api/facet/mobile/work");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { project: "fdwire", prompt: "run tests" });
});

test("tasks filter, detail and cancel use encoded task paths", async () => {
  const { calls, client } = fakeTransport((c) => {
    if (c.path === "/api/facet/mobile/work?project=fd%20wire") return [200, { ok: true, tasks: [{ id: "m-1", state: "committed" }] }];
    if (c.path.endsWith("/cancel")) return [200, { ok: true, task: { id: "m 9", state: "abandoned" } }];
    return [200, { ok: true, task: { id: "m 9", state: "working" }, output: "done" }];
  });
  const list = await client.tasks("fd wire");
  assert.equal(list.tasks[0].id, "m-1");
  assert.equal(calls[0].path, "/api/facet/mobile/work?project=fd%20wire");

  const detail = await client.task("m 9");
  assert.equal(detail.output, "done");
  assert.equal(calls[1].path, "/api/facet/mobile/work/m%209");

  const cancelled = await client.cancel("m 9");
  assert.equal(cancelled.task.state, "abandoned");
  assert.equal(calls[2].path, "/api/facet/mobile/work/m%209/cancel");
  assert.equal(calls[2].method, "POST");
});

test("errors carry stable codes the page renders", async () => {
  const unauth = fakeTransport(() => [401, { ok: false, error: "Authentication required" }]);
  await assert.rejects(
    () => unauth.client.machines(),
    (err) => err instanceof FacetMobileError && err.code === "unauthorized" && facetErrorCode(err) === "unauthorized",
  );

  const unhosted = fakeTransport(() => [409, { ok: false, code: "project_unhosted", error: "no node hosts project 'x'" }]);
  await assert.rejects(
    () => unhosted.client.work({ project: "x", prompt: "y" }),
    (err) => facetErrorCode(err) === "project_unhosted",
  );

  const offline = fakeTransport(() => [409, { ok: false, code: "project_node_offline", error: "offline" }]);
  await assert.rejects(
    () => offline.client.work({ project: "x", prompt: "y" }),
    (err) => facetErrorCode(err) === "project_node_offline",
  );

  const unreachable = createFacetMobileClient(async () => {
    throw new Error("request:fail url not in domain list");
  });
  await assert.rejects(
    () => unreachable.machines(),
    (err) => err.code === "unreachable" && facetErrorCode(err) === "unreachable",
  );

  const notFound = fakeTransport(() => [404, { ok: false, code: "NO_TASK", error: "no work task 'x'" }]);
  await assert.rejects(
    () => notFound.client.task("x"),
    (err) => facetErrorCode(err) === "no_task",
  );

  assert.equal(facetErrorCode(new Error("boom")), "unknown");
});

test("terminal task states never offer cancel", () => {
  for (const s of ["committed", "predicate_failed", "abandoned", "not_executed"]) assert.equal(isTerminalTaskState(s), true, s);
  for (const s of ["pending", "leased", "working", "produced", undefined]) assert.equal(isTerminalTaskState(s), false, String(s));
});