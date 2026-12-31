// ── 证据链端到端闸（2026-12-14，goal: 验证证据应是 tide 的机制）────────────
//
// 用户目标原文：「验证要有证据呢，比如截图和视频，组织化存储起来，这应该是
// tide 的一个机制，应该能在 tide 的 dashboard 上看到这些内容」。
//
// Three links must hold TOGETHER or "evidence on the dashboard" is hand-waving:
//   ① a gate event carrying browser artifacts (the shape the broker writes)
//   ② harvestEvidenceByTask lifts them into the attention face with a fetchable URL
//   ③ GET /api/tide/evidence serves the bytes from FACET_EVIDENCE_DIR
// This test drives one real-shaped ledger row through all three, so a rename in
// any link goes red HERE instead of being discovered by a human screenshot.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";
import Database from "better-sqlite3";
import { harvestEvidenceByTask } from "./tide-human-board.js";
import { registerTideOverviewRoutes } from "./tide-overview-routes.js";

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

/** The exact detail shape the broker/gate writes (checks[].evidence.items[].evidence.browser.artifacts). */
function gateDetailWithArtifact(relPath) {
  return JSON.stringify({
    verdict: "pass",
    missing: [],
    checks: [
      { id: "file-whitelist", status: "pass", reason: "n/a" },
      { id: "ci", status: "pass", reason: "n/a" },
      {
        id: "acceptance",
        status: "pass",
        reason: null,
        evidence: {
          items: [
            {
              id: "board-renders",
              status: "pass",
              evidence: { browser: { artifacts: [{ kind: "screenshot", step: 1, path: relPath, bytes: PNG_1PX.length }] } },
            },
          ],
        },
      },
      { id: "openspec", status: "pass", reason: null },
    ],
  });
}

test("证据链端到端：gate 事件 → attention 面 → 路由可取字节", async () => {
  const evidenceRoot = mkdtempSync(path.join(tmpdir(), "evidence-e2e-"));
  const prevEv = process.env.FACET_EVIDENCE_DIR;
  process.env.FACET_EVIDENCE_DIR = evidenceRoot;
  const rel = "owner@local/run-e2e/step-1.png";
  mkdirSync(path.join(evidenceRoot, path.dirname(rel)), { recursive: true });
  writeFileSync(path.join(evidenceRoot, rel), PNG_1PX);

  const db = new Database(":memory:");
  db.exec("CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT, at INTEGER)");
  db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)")
    .run("bl-x--1.1", "task.gate", gateDetailWithArtifact(rel), Date.now());

  // ② harvest lifts the artifact with a fetchable url
  const harvested = harvestEvidenceByTask(db, ["bl-x--1.1"]);
  const rows = harvested["bl-x--1.1"] ?? [];
  assert.equal(rows.length, 1, "attention face must carry the screenshot row");
  assert.match(rows[0].url, /^\/api\/tide\/evidence\?path=/, "the row must carry a fetchable URL");
  assert.ok(rows[0].url.includes(encodeURIComponent(rel)) || rows[0].url.includes(rel), "URL names the persisted file");

  // ③ the route serves those exact bytes
  const app = express();
  app.use(express.json());
  registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "t@local", via: "local" }) });
  const srv = app.listen(0);
  try {
    const port = srv.address().port;
    const res = await fetch(`http://127.0.0.1:${port}${rows[0].url}`);
    assert.equal(res.status, 200, "evidence route must serve the harvested path");
    assert.equal(res.headers.get("content-type"), "image/png");
    const got = Buffer.from(await res.arrayBuffer());
    assert.deepEqual(got, PNG_1PX, "served bytes must be the persisted artifact");
  } finally {
    srv.close();
    db.close();
    if (prevEv === undefined) delete process.env.FACET_EVIDENCE_DIR;
    else process.env.FACET_EVIDENCE_DIR = prevEv;
    rmSync(evidenceRoot, { recursive: true, force: true });
  }
});

test("负例：artifact 行存在但文件被删 → 路由 404，不伪造", async () => {
  const evidenceRoot = mkdtempSync(path.join(tmpdir(), "evidence-e2e-neg-"));
  const prevEv = process.env.FACET_EVIDENCE_DIR;
  process.env.FACET_EVIDENCE_DIR = evidenceRoot;
  const rel = "owner@local/run-gone/step-1.png"; // never written
  const db = new Database(":memory:");
  db.exec("CREATE TABLE task_events (id INTEGER PRIMARY KEY, task_id TEXT, kind TEXT, detail TEXT, at INTEGER)");
  db.prepare("INSERT INTO task_events (task_id, kind, detail, at) VALUES (?,?,?,?)")
    .run("bl-y--1.1", "task.gate", gateDetailWithArtifact(rel), Date.now());
  const harvested = harvestEvidenceByTask(db, ["bl-y--1.1"]);
  assert.equal((harvested["bl-y--1.1"] ?? []).length, 1, "the row still exists (ledger says evidence was produced)");

  const app = express();
  registerTideOverviewRoutes(app, { resolveUser: () => ({ email: "t@local", via: "local" }) });
  const srv = app.listen(0);
  try {
    const port = srv.address().port;
    const res = await fetch(`http://127.0.0.1:${port}${harvested["bl-y--1.1"][0].url}`);
    assert.equal(res.status, 404, "missing bytes must 404 — never a fabricated image");
  } finally {
    srv.close();
    db.close();
    if (prevEv === undefined) delete process.env.FACET_EVIDENCE_DIR;
    else process.env.FACET_EVIDENCE_DIR = prevEv;
    rmSync(evidenceRoot, { recursive: true, force: true });
  }
});
