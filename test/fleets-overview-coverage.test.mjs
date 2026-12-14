// fix-fleets-overview-truncation-and-count-form — the overview endpoint may
// keep its 50-fleet sampling cap, but it MUST say so (total/returned/truncated)
// and MUST expose openDecisions as a number, same shape as /api/fleets.
// Negative proof: an owner with >50 fleets and an open decision on a fleet past
// the cap is never silently dropped — the response marks itself truncated so the
// board labels the partial coverage instead of reading a false "0 abnormal".
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createFleetDatabase, setFleetDatabase } from "../server/routes/fleets-db.js";
import { createFleetRoutes } from "../server/routes/fleets.js";

async function setup(owner, count) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fleet-overview-"));
  const db = createFleetDatabase({ file: path.join(dir, "fleets.db") });
  const ids = [];
  for (let i = 0; i < count; i += 1) {
    const id = `f${String(i).padStart(2, "0")}`;
    ids.push(id);
    db.createFleet({ id, name: `Team ${i}`, ownerEmail: owner });
  }
  setFleetDatabase(db);
  const app = express();
  app.use(express.json());
  createFleetRoutes(app, { cellUserEmail: owner });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    ids,
    get: (p) => fetch(`${base}${p}`),
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

test("overview: ≤50 fleets is complete — truncated=false, openDecisions is a number", async () => {
  const h = await setup("owner@local", 3);
  try {
    const body = await (await h.get("/api/fleets/overview")).json();
    assert.equal(body.total, 3);
    assert.equal(body.returned, 3);
    assert.equal(body.truncated, false);
    for (const f of body.fleets) {
      assert.equal(typeof f.openDecisions, "number");
      assert.ok(Array.isArray(f.openDecisionTop));
    }
  } finally {
    await h.close();
  }
});

test("overview: >50 fleets marks coverage explicitly; a past-cap open decision is not silently dropped", async () => {
  const h = await setup("owner@local", 60);
  try {
    const first = await (await h.get("/api/fleets/overview")).json();
    assert.equal(first.total, 60);
    assert.equal(first.returned, 50);
    assert.equal(first.truncated, true, "must announce the cap instead of passing 50 off as all 60");
    // Pick a fleet the cap omitted, give it the only open decision.
    const omitted = h.ids.find((id) => !first.fleets.some((f) => f.id === id));
    assert.ok(omitted, "expected at least one fleet beyond the 50 cap");
    h.db.createMember({ id: "m-omitted", fleetId: omitted, title: "Only member", targetKind: "a2a", targetId: "x" });
    h.db.appendDecision({ id: "d-omitted", fleetId: omitted, memberId: "m-omitted", question: "Only abnormal fleet?", severity: "high" });

    const second = await (await h.get("/api/fleets/overview")).json();
    assert.equal(second.total, 60);
    assert.equal(second.returned, 50);
    assert.equal(second.truncated, true);
    assert.ok(
      !second.fleets.some((f) => f.id === omitted),
      "the past-cap fleet is not in the sample — hence truncated=true is what keeps its anomaly from reading as 0",
    );
    for (const f of second.fleets) assert.equal(typeof f.openDecisions, "number");
  } finally {
    await h.close();
  }
});

test("board marks the abnormal count itself partial when the overview is truncated", () => {
  const src = fs.readFileSync(
    new URL("../web/src/components/fleet/TeamsOverviewBoard.tsx", import.meta.url),
    "utf8",
  );
  // The coverage note alone left "异常 N" reading as a complete verdict. The
  // number itself must switch to the partial copy when truncated, and carry a
  // machine-readable marker so the state is assertable.
  assert.match(src, /overviewTruncated[\s\S]{0,200}abnormalPartial/);
  assert.match(src, /data-partial/);
  for (const lang of ["zh-CN", "en", "ja", "fr", "es"]) {
    const json = JSON.parse(
      fs.readFileSync(new URL(`../web/src/locales/${lang}/common.json`, import.meta.url), "utf8"),
    );
    assert.ok(
      json.agentTeams?.overview?.abnormalPartial,
      `${lang}/common.json is missing agentTeams.overview.abnormalPartial`,
    );
  }
});
