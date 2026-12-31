// bench workbench entry — FACET unified workbench page (`GET /bench/workbench`)
// Run: node --test test/bench-workbench-page.test.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createPluginHost } from "../facet/plugin-host.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "bench");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "bench-workbench-page-"));
process.on("exit", () => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
});

function listen(host) {
  const middleware = host.middleware();
  const server = http.createServer((req, res) => middleware(req, res, () => {
    res.statusCode = 404;
    res.end("not found");
  }));
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        close: async () => {
          server.closeAllConnections?.();
          await new Promise((done) => server.close(done));
        },
      });
    });
  });
}

async function withHost(resolveUser, fn) {
  const root = fs.mkdtempSync(path.join(tmpRoot, "host-"));
  const host = createPluginHost({ root, operator: () => "test", resolveUser });
  await host.open();
  host.install({ source: PACK_DIR });
  const server = await listen(host);
  try {
    await fn(server);
  } finally {
    await server.close();
    await host.close();
  }
}

test("workbench page requires a FACET identity (anonymous is 401, no page chrome)", async () => {
  await withHost(undefined, async (server) => {
    const res = await fetch(`${server.origin}/bench/workbench`);
    assert.equal(res.status, 401);
    const body = await res.text();
    assert.match(body, /登录/);
    assert.doesNotMatch(body, /知验台工作台<\/title>/);
  });
});

test("workbench page is served same-origin with CSP and reads kernel via proxy paths", async () => {
  await withHost(
    () => ({ email: "owner@local", groups: [], via: "local" }),
    async (server) => {
      const res = await fetch(`${server.origin}/bench/workbench`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /text\/html/);
      assert.match(res.headers.get("content-security-policy") ?? "", /connect-src 'self'/);
      assert.equal(res.headers.get("x-content-type-options"), "nosniff");
      assert.equal(res.headers.get("cache-control"), "no-store");
      const body = await res.text();
      for (const needle of [
        "知验台工作台",
        "/bench/kernel/healthz",
        "/bench/kernel/api/rubrics",
        "/bench/kernel/api/prompts",
        "/bench/kernel/api/evaluate",
        "/bench/kernel/api/compare",
        "/bench/assets",
        "/bench/status",
        "BENCH_KERNEL_REPO",
      ]) {
        assert.ok(body.includes(needle), `workbench HTML should include ${needle}`);
      }
      assert.ok(!body.includes("owner@local"), "page must not embed the user's email");
      assert.ok(!body.includes("supervisor-test-secret") && !body.includes("BENCH_KERNEL_SECRET="), "no secret in page");
    },
  );
});

test("bench manifest declares a dashboard entry pointing at the unified workbench", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PACK_DIR, "manifest.json"), "utf8"));
  assert.equal(Array.isArray(manifest.dashboards), true);
  const board = manifest.dashboards.find((entry) => entry.id === "workbench");
  assert.ok(board, "workbench dashboard must be declared");
  assert.equal(board.title, "知验台工作台");
  const html = board.files["web/index.html"];
  assert.match(html, /\/bench\/workbench/);
});