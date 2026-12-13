// Tests for scripts/lib/harness-delivery-matrix.mjs (task 11.2).
//
// The rig's whole job is to refuse a green it cannot evidence, so every test
// here is about a cell staying RED for a specific named reason. A test that
// only proves "green when green" would be exactly the failure mode the spec
// (`harness-delivery-matrix`: 配置存在≠能力成立) exists to prevent.
//
//   node --test scripts/lib/harness-delivery-matrix.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  DEFAULT_MAX_AGE_HOURS,
  EVIDENCE_KIND,
  EVIDENCE_SOURCES,
  EVIDENCE_VERSION,
  FACES,
  FACE_SOURCE,
  MATTERMOST_CHANNEL,
  alertPayload,
  buildMatrix,
  evaluateSource,
  faceValue,
  loadFlotillaProfiles,
  normalizeArtifact,
  parseArgs,
  postAlert,
  renderFaceLines,
  renderProfileLines,
  renderRunbook,
  resolveCell,
  runMatrix,
} from "./harness-delivery-matrix.mjs";

const NOW = new Date("2026-12-11T02:00:00.000Z");
const PROFILES = ["doubao", "claude-code"];

/** A complete, fresh, per-profile artifact for any source. */
function artifact(source, { at = "2026-12-11T01:00:00.000Z", profiles = PROFILES, ok = true, detail = "14/14 PASS", artifactPath = null } = {}) {
  return JSON.stringify({
    kind: EVIDENCE_KIND,
    version: EVIDENCE_VERSION,
    source,
    ok,
    at,
    artifact: artifactPath,
    profiles,
    detail,
  });
}

/** Every source green and covering both profiles. */
function greenIO(overrides = {}) {
  const files = {
    "acpx-conformance.json": artifact("acpx-conformance"),
    "dsh-contracts.json": artifact("contracts-suite", { detail: "22/22 PASS" }),
    "flotilla-doubao-real-gun.json": artifact("flotilla-doubao-real-gun", { detail: "cite:step=3-real-turn" }),
  };
  return {
    exists: (file) => Object.keys(files).some((name) => file.endsWith(name)),
    readFile: (file) => {
      for (const [name, body] of Object.entries(files)) if (file.endsWith(name)) return body;
      throw Object.assign(new Error(`ENOENT ${file}`), { code: "ENOENT" });
    },
    maxAgeHours: DEFAULT_MAX_AGE_HOURS,
    ...overrides,
  };
}

// ── the contract of the four faces ──────────────────────────────────────────

test("each of the four faces has exactly one evidence source, and capture/recall never borrow acpx's", () => {
  assert.deepEqual([...FACES], ["skills", "toolface", "capture", "recall"]);
  for (const face of FACES) assert.ok(EVIDENCE_SOURCES[FACE_SOURCE[face]], `${face} has no source`);
  // tasks.md 11.2 names the mapping; a silent swap here would make the matrix
  // report a contracts-suite run as "skills delivered".
  assert.equal(FACE_SOURCE.skills, "acpx-conformance");
  assert.equal(FACE_SOURCE.toolface, "acpx-conformance");
  assert.equal(FACE_SOURCE.capture, "contracts-suite");
  assert.equal(FACE_SOURCE.recall, "flotilla-doubao-real-gun");
  assert.equal(MATTERMOST_CHANNEL, "#facet-harness-matrix");
});

test("profiles come from the catalog's flotilla record, never a second copy", () => {
  const profiles = loadFlotillaProfiles();
  for (const id of ["claude-code", "doubao", "qwen", "opencode", "kimi", "deepseek-harness"]) {
    assert.ok(profiles.includes(id), `catalog flotilla.execute.profiles is missing ${id}`);
  }
  assert.equal(new Set(profiles).size, profiles.length, "catalog profiles are not unique");
});

test("loadFlotillaProfiles refuses a catalog with no flotilla profiles instead of inventing one", () => {
  assert.throws(
    () => loadFlotillaProfiles("/repo", () => JSON.stringify({ harnesses: [{ id: "flotilla", execute: {} }] })),
    (e) => e.code === "CATALOG_FLOTILLA_PROFILES_MISSING",
  );
});

// ── artifact judgement ──────────────────────────────────────────────────────

test("normalizeArtifact rejects artifacts that cannot be tied to a source and a run", () => {
  const base = { kind: EVIDENCE_KIND, version: EVIDENCE_VERSION, source: "acpx-conformance", ok: true, at: NOW.toISOString(), profiles: ["doubao"] };
  assert.equal(normalizeArtifact(base, "acpx-conformance").ok, true);
  assert.equal(normalizeArtifact(null, "acpx-conformance").reason, "artifact_not_an_object");
  assert.equal(normalizeArtifact({ ...base, kind: "other" }, "acpx-conformance").reason, "artifact_kind_mismatch");
  assert.equal(normalizeArtifact({ ...base, version: 2 }, "acpx-conformance").reason, "artifact_version_unsupported");
  assert.equal(normalizeArtifact({ ...base, source: "contracts-suite" }, "acpx-conformance").reason, "artifact_source_mismatch");
  assert.equal(normalizeArtifact({ ...base, ok: false }, "acpx-conformance").reason, "artifact_run_not_ok");
  assert.equal(normalizeArtifact({ ...base, at: "not-a-date" }, "acpx-conformance").reason, "artifact_at_invalid");
  // A per-profile source that does not name the profile proves nothing.
  assert.equal(normalizeArtifact({ ...base, profiles: [] }, "acpx-conformance").reason, "artifact_profiles_missing");
  // ...but a layer-wide source (our contracts) is fine without profiles.
  assert.equal(normalizeArtifact({ ...base, source: "contracts-suite", profiles: undefined }, "contracts-suite").ok, true);
});

test("evaluateSource: missing / invalid / stale / ok are four distinct verdicts", () => {
  const missing = evaluateSource("acpx-conformance", { exists: () => false, readFile: () => "", maxAgeHours: 36 });
  assert.equal(missing.status, "missing");
  assert.match(missing.reason, /produce it with: pnpm --filter acpx run conformance:run/);
  assert.ok(missing.evidencePath.endsWith("evidence/acpx-conformance.json"), "a missing face still prints the path it looked at");

  const invalid = evaluateSource("acpx-conformance", { exists: () => true, readFile: () => "{not json", maxAgeHours: 36 });
  assert.equal(invalid.status, "invalid");
  assert.match(invalid.reason, /not valid JSON/);

  const wrongSource = evaluateSource("acpx-conformance", { exists: () => true, readFile: () => artifact("contracts-suite"), maxAgeHours: 36 });
  assert.equal(wrongSource.status, "invalid");
  assert.match(wrongSource.reason, /artifact_source_mismatch/);

  const fresh = evaluateSource("acpx-conformance", { ...greenIO(), now: NOW });
  assert.equal(fresh.status, "ok");
  assert.equal(fresh.at, "2026-12-11T01:00:00.000Z");
  assert.deepEqual(fresh.profiles, PROFILES);

  const stale = evaluateSource("acpx-conformance", { ...greenIO({ readFile: () => artifact("acpx-conformance", { at: "2026-12-01T00:00:00.000Z" }) }), now: NOW });
  assert.equal(stale.status, "stale");
  assert.match(stale.reason, /old \(limit 36h\)/);
});

test("evaluateSource points at the raw log the artifact cites, not just the claim", () => {
  const io = greenIO({ readFile: () => artifact("acpx-conformance", { artifactPath: "acpx-conformance-2026-12-11.log" }) });
  const status = evaluateSource("acpx-conformance", { ...io, now: NOW });
  assert.ok(status.evidencePath.endsWith("evidence/acpx-conformance-2026-12-11.log"), status.evidencePath);
});

test("resolveCell: a doubao-only run cannot make `kimi` recall look present", () => {
  const conformance = { status: "ok", profiles: ["doubao"], evidencePath: "/ev/acpx.json" };
  assert.equal(resolveCell("doubao", "skills", conformance).value, "present");
  const kimi = resolveCell("kimi", "skills", conformance);
  assert.equal(kimi.value, "missing");
  assert.match(kimi.reason, /covered doubao, not kimi/);

  // A layer-wide source covers every profile...
  const contracts = { status: "ok", profiles: [], evidencePath: "/ev/contracts.json" };
  assert.equal(resolveCell("kimi", "capture", contracts).value, "present");
  // ...but a stale one covers none, and says why.
  const stale = resolveCell("kimi", "capture", { status: "stale", profiles: [], reason: "artifact is 90h old (limit 36h)", evidencePath: "/ev/contracts.json" });
  assert.equal(stale.value, "stale");
  assert.match(stale.reason, /90h old/);

  assert.equal(resolveCell("doubao", "recall", undefined).value, "missing");
});

test("faceValue rolls up to the four values a reader scans for", () => {
  const cells = (values) => values.map((value) => ({ value }));
  assert.equal(faceValue(cells(["present", "present"])), "present");
  assert.equal(faceValue(cells(["present", "missing"])), "partial");
  assert.equal(faceValue(cells(["stale", "stale"])), "stale");
  assert.equal(faceValue(cells(["stale", "missing"])), "missing");
  assert.equal(faceValue(cells(["missing"])), "missing");
  assert.equal(faceValue([]), "missing");
});

// ── the matrix ──────────────────────────────────────────────────────────────

test("a fully evidenced matrix is green and every cell prints a path", () => {
  const matrix = buildMatrix({ profiles: PROFILES, io: greenIO(), now: NOW });
  assert.equal(matrix.ok, true, JSON.stringify(matrix.failures, null, 2));
  assert.deepEqual(matrix.faceValues, { skills: "present", toolface: "present", capture: "present", recall: "present" });
  assert.equal(matrix.cells.length, PROFILES.length * FACES.length);
  for (const cell of matrix.cells) {
    assert.equal(cell.value, "present");
    assert.ok(typeof cell.evidencePath === "string" && cell.evidencePath.length > 0, `${cell.profile}/${cell.face} has no path`);
  }
  assert.deepEqual(matrix.failures, []);

  // The four lines 11.2 asks for: value + evidence path, one per face.
  const lines = renderFaceLines(matrix);
  assert.equal(lines.length, 4);
  for (const face of FACES) {
    const line = lines.find((l) => l.startsWith(`face=${face.padEnd(8)}`));
    assert.ok(line, `no line for ${face}`);
    assert.match(line, /value=present/);
    assert.match(line, /evidence=\/.+\.json/);
  }
  assert.equal(renderProfileLines(matrix).length, PROFILES.length);
});

test("with no artifacts at all (this machine) the matrix is RED and names every path it looked for", () => {
  const matrix = buildMatrix({ profiles: PROFILES, io: { exists: () => false, readFile: () => "" }, now: NOW });
  assert.equal(matrix.ok, false);
  for (const face of FACES) {
    assert.equal(matrix.faceValues[face], "missing", `${face} must not be green without an artifact`);
    assert.equal(matrix.summary[face].present, 0);
    assert.equal(matrix.summary[face].missing, PROFILES.length);
  }
  assert.equal(matrix.failures.length, PROFILES.length * FACES.length);
  for (const status of Object.values(matrix.sources)) {
    assert.equal(status.status, "missing");
    assert.ok(status.evidencePath.includes("evidence/"), "a missing source still prints where it looked");
  }
});

test("one missing face is enough to keep the whole matrix red (no averaging)", () => {
  const io = greenIO();
  const matrix = buildMatrix({
    profiles: PROFILES,
    now: NOW,
    io: {
      ...io,
      exists: (file) => !file.endsWith("flotilla-doubao-real-gun.json") && io.exists(file),
    },
  });
  assert.equal(matrix.ok, false);
  assert.deepEqual(matrix.faceValues, { skills: "present", toolface: "present", capture: "present", recall: "missing" });
  assert.ok(matrix.failures.every((c) => c.face === "recall"));
});

test("a stale acpx run turns skills+toolface stale while capture stays present", () => {
  const io = greenIO();
  const matrix = buildMatrix({
    profiles: ["doubao"],
    now: NOW,
    io: { ...io, readFile: (f) => (f.endsWith("acpx-conformance.json") ? artifact("acpx-conformance", { at: "2026-12-01T00:00:00.000Z" }) : io.readFile(f)) },
  });
  assert.equal(matrix.faceValues.skills, "stale");
  assert.equal(matrix.faceValues.toolface, "stale");
  assert.equal(matrix.faceValues.capture, "present");
  assert.equal(matrix.ok, false);
});

test("an empty profile list is red, never vacuously green", () => {
  const matrix = buildMatrix({ profiles: [], io: greenIO(), now: NOW });
  assert.equal(matrix.ok, false);
  assert.equal(matrix.faceValues.skills, null);
});

// ── alerting ────────────────────────────────────────────────────────────────

test("alertPayload posts to #facet-harness-matrix and carries the failing face + path", () => {
  const matrix = buildMatrix({ profiles: PROFILES, io: { exists: () => false, readFile: () => "" }, now: NOW });
  const payload = alertPayload(matrix);
  assert.equal(payload.channel, "#facet-harness-matrix");
  assert.match(payload.text, /harness-delivery-matrix: RED/);
  for (const face of FACES) assert.match(payload.text, new RegExp(`\\*\\*${face}\\*\\*`));
  assert.match(payload.text, /evidence\/acpx-conformance\.json/);
  assert.match(payload.text, new RegExp(matrix.generatedAt));
});

test("postAlert never claims a delivery it did not get", async () => {
  const payload = { channel: MATTERMOST_CHANNEL, text: "hi" };

  const noHook = await postAlert({ webhookUrl: null, payload });
  assert.deepEqual([noHook.delivered, noHook.code], [false, "no_webhook"]);

  const noFetch = await postAlert({ webhookUrl: "https://mm.example/hooks/x", payload, fetchImpl: null });
  assert.deepEqual([noFetch.delivered, noFetch.code], [false, "no_fetch"]);

  const ok = await postAlert({
    webhookUrl: "https://mm.example/hooks/x",
    payload,
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://mm.example/hooks/x");
      assert.equal(init.method, "POST");
      assert.equal(JSON.parse(init.body).channel, MATTERMOST_CHANNEL);
      return { ok: true, status: 200, text: async () => "ok" };
    },
  });
  assert.deepEqual([ok.delivered, ok.code, ok.status], [true, "delivered", 200]);

  const http = await postAlert({ webhookUrl: "https://mm.example/hooks/x", payload, fetchImpl: async () => ({ ok: false, status: 500, text: async () => "boom" }) });
  assert.deepEqual([http.delivered, http.code, http.status], [false, "http_error", 500]);

  const boom = await postAlert({
    webhookUrl: "https://mm.example/hooks/x",
    payload,
    fetchImpl: async () => {
      throw new Error("ECONNREFUSED");
    },
  });
  assert.deepEqual([boom.delivered, boom.code], [false, "network_error"]);
});

test("runMatrix alerts exactly once when red, and not at all when green", async () => {
  const red = await runMatrix({ profiles: PROFILES, io: { exists: () => false, readFile: () => "" }, now: NOW, send: async (matrix) => ({ delivered: true, code: "delivered", status: 200, channel: alertPayload(matrix).channel }) });
  assert.equal(red.matrix.ok, false);
  assert.equal(red.alert.code, "delivered");

  const green = await runMatrix({ profiles: PROFILES, io: greenIO(), now: NOW, send: async () => { throw new Error("must not alert a green matrix"); } });
  assert.equal(green.matrix.ok, true);
  assert.equal(green.alert.code, "not_needed");

  const suppressed = await runMatrix({ profiles: PROFILES, io: { exists: () => false, readFile: () => "" }, now: NOW, alert: false });
  assert.equal(suppressed.alert.code, "suppressed");
});

test("runMatrix with no webhook reports no_webhook instead of pretending it warned", async () => {
  const previous = process.env.MATTERMOST_HARNESS_MATRIX_WEBHOOK;
  const previousFallback = process.env.MATTERMOST_WEBHOOK_URL;
  delete process.env.MATTERMOST_HARNESS_MATRIX_WEBHOOK;
  delete process.env.MATTERMOST_WEBHOOK_URL;
  try {
    const { alert } = await runMatrix({ profiles: PROFILES, io: { exists: () => false, readFile: () => "" }, now: NOW });
    assert.deepEqual([alert.delivered, alert.code], [false, "no_webhook"]);
    assert.equal(alert.channel, MATTERMOST_CHANNEL);
  } finally {
    if (previous !== undefined) process.env.MATTERMOST_HARNESS_MATRIX_WEBHOOK = previous;
    if (previousFallback !== undefined) process.env.MATTERMOST_WEBHOOK_URL = previousFallback;
  }
});

// ── CLI surface ─────────────────────────────────────────────────────────────

test("parseArgs rejects unknown flags and bad numbers instead of guessing", () => {
  assert.deepEqual(parseArgs(["--profiles", "doubao,kimi", "--no-alert"]), {
    json: false,
    profiles: ["doubao", "kimi"],
    evidenceRoot: null,
    maxAgeHours: DEFAULT_MAX_AGE_HOURS,
    runbook: false,
    alert: false,
    webhook: null,
    help: false,
  });
  assert.throws(() => parseArgs(["--nope"]), /unknown argument: --nope/);
  assert.throws(() => parseArgs(["--max-age-hours", "0"]), /positive number/);
  assert.throws(() => parseArgs(["--profiles"]), /comma-separated/);
  assert.throws(() => parseArgs(["--evidence-root"]), /needs a directory/);
});

test("the runbook names the three real-machine commands and writes no green", () => {
  const lines = renderRunbook().join("\n");
  assert.match(lines, /pnpm --filter acpx run conformance:run/);
  assert.match(lines, /node scripts\/dsh-contracts\.mjs/);
  assert.match(lines, /flotilla-doubao-real-gun\.mjs/);
  assert.match(lines, /读取 CPI_YOY @ 2024-02-01/);
  // The runbook describes the artifact contract an operator must write by hand
  // after a real run; it must never contain a pre-filled success.
  assert.match(lines, /ok:true, at:"<ISO>"/);
});
