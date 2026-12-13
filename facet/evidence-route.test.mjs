// ── evidence file route tests (2026-12-13) ────────────────────────────────
//
// The goal requires 验证岗 screenshots to be visible on the dashboard. Files are
// already persisted under FACET_EVIDENCE_DIR; this route is the READ face. The
// containment rules are the security boundary — pin them.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

async function withServer(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), "evidence-route-"));
  const prev = process.env.FACET_EVIDENCE_DIR;
  process.env.FACET_EVIDENCE_DIR = dir;
  mkdirSync(path.join(dir, "owner@local", "run-1"), { recursive: true });
  writeFileSync(path.join(dir, "owner@local", "run-1", "step-1.png"), PNG_1PX);
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "t@local", via: "local" }) });
  const srv = app.listen(0);
  const port = srv.address().port;
  try {
    await fn(`http://127.0.0.1:${port}`, dir);
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.FACET_EVIDENCE_DIR;
    else process.env.FACET_EVIDENCE_DIR = prev;
    rmSync(dir, { recursive: true, force: true });
  }
}

test("serves a persisted screenshot with its real content-type", async () => {
  await withServer(async (base) => {
    const r = await fetch(`${base}/api/tide/evidence?path=${encodeURIComponent("owner@local/run-1/step-1.png")}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "image/png");
    const buf = Buffer.from(await r.arrayBuffer());
    assert.deepEqual(buf, PNG_1PX);
  });
});

test("refuses traversal, non-served extensions, and missing files", async () => {
  await withServer(async (base) => {
    const esc = await (await fetch(`${base}/api/tide/evidence?path=${encodeURIComponent("../../../../etc/passwd")}`)).json();
    assert.equal(esc.error.reason, "path_escapes_evidence_root");
    const abs = await (await fetch(`${base}/api/tide/evidence?path=${encodeURIComponent("/etc/passwd")}`)).json();
    assert.equal(abs.error.reason, "path_escapes_evidence_root");
    const ext = await fetch(`${base}/api/tide/evidence?path=${encodeURIComponent("owner@local/run-1/step-1.png.exe")}`);
    assert.equal(ext.status, 415);
    const missing = await fetch(`${base}/api/tide/evidence?path=${encodeURIComponent("owner@local/none.png")}`);
    assert.equal(missing.status, 404);
    const nopath = await fetch(`${base}/api/tide/evidence`);
    assert.equal(nopath.status, 400);
  });
});
