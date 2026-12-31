// facet verify — verification ability layer CLI.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { verifyAbilities, verifyMain } from "./verify-commands.mjs";
import { recordMetricEvidence } from "../../lib/verify-metric-evidence.js";

function capture(fn) {
  const lines = [];
  const out = (s) => lines.push(String(s));
  return Promise.resolve(fn(out)).then((code) => ({ code, lines }));
}

test("verify abilities lists the registry and exposes schema metadata", async () => {
  const { code, lines } = await capture((out) => verifyMain(["abilities", "--json"], { out }));
  assert.equal(code, 0);
  const payload = JSON.parse(lines.at(-1));
  assert.equal(payload.ok, true);
  assert.equal(payload.schema, "verify-ability/1");
  assert.deepEqual(payload.abilities.map((a) => a.id), ["ci-evidence", "ui-evidence", "metric-assertion"]);
  assert.equal(payload.abilities.find((a) => a.id === "metric-assertion").acceptanceKind, "metric-assertion");

  const text = await capture((out) => verifyAbilities({ out }));
  assert.equal(text.code, 0);
  assert.match(text.lines.join("\n"), /metric-assertion/);
});

test("verify ability metric-assertion evaluates recorded evidence through the registry", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "facet-verify-cli-"));
  try {
    const now = Date.now() - 60_000;
    const assertion = { id: "us-alpha.A1", kind: "metric-assertion", metric: "tide.done_cards", op: "gte", threshold: 1 };
    const snapshot = {
      schema: "facet-metrics-snapshot/1",
      bucket: "2026-12-29",
      takenAt: now,
      collectors: [{ id: "tide", layer: "tide", status: "ok", metrics: { "tide.done_cards": { value: 4, unit: "张" } } }],
    };
    const rec = recordMetricEvidence({ workspace: ws, changeId: "cli-change", assertion, snapshot, now });
    assert.equal(rec.ok, true, rec.errors?.join("; "));

    const pass = await capture((out) =>
      verifyMain([
        "ability", "metric-assertion",
        "--workspace", ws,
        "--change", "cli-change",
        "--metric", "tide.done_cards",
        "--op", ">=",
        "--threshold", "1",
        "--json",
      ], { out }),
    );
    assert.equal(pass.code, 0);
    const passed = JSON.parse(pass.lines.at(-1));
    assert.equal(passed.ability, "metric-assertion");
    assert.equal(passed.status, "pass");
    assert.equal(passed.proof.value, 4);

    const fail = await capture((out) =>
      verifyMain([
        "ability", "metric-assertion",
        "--workspace", ws,
        "--change", "cli-change",
        "--metric", "tide.done_cards",
        "--op", "gte",
        "--threshold", "5",
        "--json",
      ], { out }),
    );
    assert.equal(fail.code, 1);
    const failed = JSON.parse(fail.lines.at(-1));
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "METRIC_EVIDENCE_MISMATCH");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("verify ability ui-evidence evaluates bundle + changed files", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-verify-ui-"));
  try {
    const bundle = {
      scenarios: [{ id: "s1", result: "pass", artifacts: [] }],
      customerView: { visible: false },
    };
    const file = path.join(dir, "bundle.json");
    fs.writeFileSync(file, JSON.stringify(bundle));
    const na = await capture((out) =>
      verifyMain(["ability", "ui-evidence", "--bundle", file, "--changed-file", "lib/x.js", "--json"], { out }),
    );
    assert.equal(na.code, 0);
    assert.equal(JSON.parse(na.lines.at(-1)).status, "not_applicable");

    const fail = await capture((out) =>
      verifyMain(["ability", "ui-evidence", "--bundle", file, "--changed-file", "web/src/App.tsx", "--json"], { out }),
    );
    assert.equal(fail.code, 1);
    const payload = JSON.parse(fail.lines.at(-1));
    assert.equal(payload.ability, "ui-evidence");
    assert.equal(payload.code, "UI_EVIDENCE_MISSING");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("verify ability ci-evidence fails closed when bundle is missing; unknown ability is usage error", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "facet-verify-ci-"));
  try {
    const missing = await capture((out) =>
      verifyMain(["ability", "ci-evidence", "--workspace", ws, "--change", "no-such-change", "--json"], { out }),
    );
    assert.equal(missing.code, 1);
    const payload = JSON.parse(missing.lines.at(-1));
    assert.equal(payload.ability, "ci-evidence");
    assert.equal(payload.ok, false);

    const unknown = await verifyMain(["ability", "nope", "--json"]);
    assert.equal(unknown, 2);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});
