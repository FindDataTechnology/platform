// §3 of make-kernel-routes-host-consumed: the kernel HTTP memory route gains a
// closed-set `mutate`, and the host (server/memory-refs.js) consumes the route
// instead of hand-rolling /pages/write + /pages/mutate.
//
// Negative cases (criterion-must-fire): an unknown op must be rejected BEFORE
// any network call; a real HTTP refusal must surface with its status so the
// 404 gesture path keeps working.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHttpMemoryRoute, MEMORY_MUTATE_OPS } from "../packages/facet-kernel/src/memory.js";
import { memoryRefClientFor } from "../server/memory-refs.js";

function jsonRes(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function fakeNet(handlers) {
  const calls = [];
  const fetchImpl = async (input, init = {}) => {
    const url = typeof input === "string" ? input : String(input);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    for (const [suffix, status, payload] of handlers) {
      if (url.endsWith(suffix)) return jsonRes(status, payload);
    }
    return jsonRes(404, { error: "unexpected" });
  };
  return { calls, fetchImpl };
}

test("kernel mutate: no token degrades to null", async () => {
  assert.equal(await createHttpMemoryRoute({}).mutate({ path: "p", op: "set_tier" }), null);
});

test("kernel mutate: unknown op is rejected before any fetch", async () => {
  let forwarded = 0;
  const route = createHttpMemoryRoute({
    baseUrl: "http://mem.test",
    token: "t",
    fetchImpl: async () => { forwarded += 1; return jsonRes(200, {}); },
  });
  await assert.rejects(route.mutate({ path: "p", op: "bogus" }), (err) => {
    assert.equal(err.code, "INVALID_MEMORY_OP");
    assert.equal(err.op, "bogus");
    assert.deepEqual(err.allowed, MEMORY_MUTATE_OPS);
    return true;
  });
  assert.equal(forwarded, 0, "an unknown op must never reach the server");
});

test("kernel mutate: closed-set op forwards the gesture and returns json", async () => {
  const sent = [];
  const route = createHttpMemoryRoute({
    baseUrl: "http://mem.test",
    token: "t",
    fetchImpl: async (input, init) => { sent.push({ input, init }); return jsonRes(200, { changed: true }); },
  });
  assert.deepEqual(await route.mutate({ path: "default/references/r1.md", op: "set_tier", tier: "canonical", origin: "human" }), { changed: true });
  assert.equal(sent.length, 1);
  assert.equal(JSON.parse(sent[0].init.body).op, "set_tier");
});

test("kernel route: a real HTTP refusal throws with its status", async () => {
  const route = createHttpMemoryRoute({
    baseUrl: "http://mem.test",
    token: "t",
    fetchImpl: async () => jsonRes(404, { error: "not_found" }),
  });
  await assert.rejects(route.mutate({ path: "p", op: "set_tags", tags: [] }), (err) => {
    assert.equal(err.status, 404);
    return true;
  });
});

test("host memory-refs consumes the kernel route (payload fidelity)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "memrefs-"));
  const env = {
    CELL_MEMORY_ENABLED: "1",
    CELL_MEMORY_URL: "http://mem.test",
    CELL_MEMORY_PLATFORM_TOKEN: "pt",
    CELL_MEMORY_DATA: dir,
  };
  const net = fakeNet([
    ["/admin/mint", 200, { token: "tok" }],
    ["/pages/write", 200, { path: "default/references/r1.md", created: true }],
    ["/pages/mutate", 200, { changed: true }],
  ]);
  try {
    const cli = await memoryRefClientFor(env, "owner@example.com", net.fetchImpl);
    assert.ok(cli, "client should be available with full config");

    const out = await cli.writeReference({
      title: "标题", summary: "摘要", tags: ["a"], tier: "stable",
      source_ref: "resource:1", slug: "r1",
    });
    assert.equal(out.path, "default/references/r1.md");
    const write = net.calls.find((c) => c.url.endsWith("/pages/write"));
    assert.deepEqual(write.body, {
      project: "default", type: "reference", title: "标题", body: "摘要",
      tags: ["a"], tier: "stable", source_ref: "resource:1", slug: "r1",
    });

    assert.deepEqual(await cli.mutateReference({ path: "default/references/r1.md", op: "set_tags", tags: ["b"], origin: "human" }), { changed: true });

    const before = net.calls.length;
    await assert.rejects(cli.mutateReference({ path: "p", op: "rm_rf" }), (err) => err.code === "INVALID_MEMORY_OP");
    assert.equal(net.calls.length, before, "unknown op must not add a network call");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("host memory-refs: mutate 404 keeps its status for the gesture path", async () => {
  const dir = mkdtempSync(join(tmpdir(), "memrefs-404-"));
  const env = {
    CELL_MEMORY_ENABLED: "1",
    CELL_MEMORY_URL: "http://mem.test",
    CELL_MEMORY_PLATFORM_TOKEN: "pt",
    CELL_MEMORY_DATA: dir,
  };
  const net = fakeNet([
    ["/admin/mint", 200, { token: "tok" }],
    ["/pages/mutate", 404, { error: "missing" }],
  ]);
  try {
    const cli = await memoryRefClientFor(env, "owner2@example.com", net.fetchImpl);
    await assert.rejects(cli.mutateReference({ path: "gone", op: "set_tier", tier: "stable" }), (err) => err.status === 404);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
