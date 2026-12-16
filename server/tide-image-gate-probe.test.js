// add-image-gate-for-change-pipeline 1.3 — gate's fifth check reads a real
// image verdict, and doc-only diffs keep the original four checks.
// Run: node --test server/tide-image-gate-probe.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildImageGateProbe, worktreeImageDigestOf } from "./tide-gate-probes.js";
import { runTideGate } from "./tide-gate.js";
import { gateProbesOf } from "./tide-dispatch.js";
import {
  configureWaveLedgerDb,
  closeWaveDb,
  recordWaveEvent,
  imageGateRequestFor,
  latestImageGateVerdict,
  IMAGE_GATE_REQUESTED,
  IMAGE_GATE_VERDICT,
} from "../lib/wave-ledger.js";
import { imageSurfaceOf } from "../scripts/lib/image-gate.mjs";

const DIGEST = "a".repeat(64);
const CHANGE = "add-image-gate-for-change-pipeline";
// The real final-stage shape: flags precede --from (a `^COPY --from` parser
// would find zero sources and the fifth check would never fire).
const DOCKERFILE = [
  "FROM node AS builder",
  "COPY . .",
  "FROM node:20-alpine",
  "COPY --chown=node:node --from=builder /app/server ./server",
  "COPY --chown=node:node --from=builder /app/facet/index.js ./facet/index.js",
].join("\n");
const readDockerfile = () => DOCKERFILE;
const TASK = { taskId: "t-img", fileWhitelist: ["server/tide-gate.js"], changeId: CHANGE };
const OTHER_PROBES = {
  ci: async () => ({ status: "pass" }),
  acceptance: async () => [{ id: "a1", status: "pass" }],
  openspecValidate: async () => ({ status: "pass" }),
};

async function gateFor({ changedFiles = ["server/tide-gate.js"], verdict = null, env = {}, digest = DIGEST } = {}) {
  const evidence = { changedFiles };
  const probes = {
    ...OTHER_PROBES,
    image: buildImageGateProbe({
      task: TASK,
      evidence,
      cwd: "/worktree",
      digestOf: async () => digest,
      readVerdict: async () => verdict,
      readFile: readDockerfile,
      env,
    }),
  };
  return { evidence, gate: await runTideGate({ task: TASK, evidence, probes }) };
}

// ── positive: a pass verdict on the same sourceDigest can pass the gate ─────

test("image-relevant diff + pass verdict -> image pass, gate pass", async () => {
  const { gate } = await gateFor({ verdict: { sourceDigest: DIGEST, conclusion: "success", runId: "run-1" } });
  assert.deepEqual(gate.checks.map((c) => c.id),
    ["file-whitelist", "ci", "acceptance", "openspec", "image"]);
  assert.equal(gate.checks.find((c) => c.id === "image").status, "pass");
  assert.equal(gate.verdict, "pass");
  assert.equal(gate.ok, true);
});

// ── negative controls: no verdict / failed build must never be a free pass ──

test("no verdict -> image unknown, missing names image, reason names digest + request", async () => {
  const { gate } = await gateFor();
  const image = gate.checks.find((c) => c.id === "image");
  assert.equal(image.status, "unknown");
  assert.equal(gate.verdict, "unknown");
  assert.ok(gate.missing.includes("image"));
  assert.match(image.reason, new RegExp(DIGEST));
  assert.match(image.reason, /node scripts\/tide-image-gate\.mjs request --change add-image-gate-for-change-pipeline --worktree \./);
});

test("failed build verdict -> image fail, gate block", async () => {
  const { gate } = await gateFor({ verdict: { sourceDigest: DIGEST, conclusion: "failure", runId: "run-2" } });
  assert.equal(gate.checks.find((c) => c.id === "image").status, "fail");
  assert.equal(gate.verdict, "block");
});

test("no verdict reader wired -> unknown rather than an inferred pass", async () => {
  const probe = buildImageGateProbe({
    task: TASK,
    evidence: { changedFiles: ["server/tide-gate.js"] },
    cwd: "/worktree",
    digestOf: async () => DIGEST,
    readFile: readDockerfile,
  });
  const r = await probe(TASK);
  assert.equal(r.applicable, true);
  assert.equal(r.status, "unknown");
  assert.match(r.reason, /verdict reader not wired/);
});

test("an unread worktree gives applicable:false — never a verdict", async () => {
  const probe = buildImageGateProbe({
    task: TASK,
    evidence: { changedFiles: null },
    cwd: "/worktree",
    readFile: readDockerfile,
  });
  const r = await probe(TASK);
  assert.equal(r.applicable, false);
});

// ── negative controls: doc-only diffs and the kill switch keep four checks ──

test("openspec/docs-only diff -> checks are exactly the original four", async () => {
  const { gate } = await gateFor({ changedFiles: [
    "openspec/changes/add-image-gate-for-change-pipeline/proposal.md",
    "docs/registry-maintenance.md",
  ] });
  assert.deepEqual(gate.checks.map((c) => c.id), ["file-whitelist", "ci", "acceptance", "openspec"]);
  assert.equal(gate.verdict, "pass");
});

test("TIDE_IMAGE_GATE=off -> no image check even for an image-relevant diff", async () => {
  const { gate } = await gateFor({ env: { TIDE_IMAGE_GATE: "off" } });
  assert.deepEqual(gate.checks.map((c) => c.id), ["file-whitelist", "ci", "acceptance", "openspec"]);
  assert.equal(gate.verdict, "pass");
});

// ── assembly: the real gate path always wires the probe ─────────────────────

test("gateProbesOf always wires image; host-supplied probe still wins", async () => {
  const probes = await gateProbesOf({
    task: TASK,
    evidence: { changedFiles: ["server/tide-gate.js"] },
    cwd: "/worktree",
    given: { ...OTHER_PROBES },
  });
  assert.equal(typeof probes.image, "function");

  const injected = async () => ({ applicable: false });
  const overridden = await gateProbesOf({
    task: TASK, evidence: {}, cwd: "/worktree", given: { image: injected },
  });
  assert.equal(overridden.image, injected);
});

// ── real data: the repo's own Dockerfile triggers on a server file ──────────

test("real Dockerfile's --chown COPY lines make a server change relevant", () => {
  const dockerfileText = fs.readFileSync(path.resolve(import.meta.dirname, "..", "Dockerfile"), "utf8");
  assert.match(dockerfileText, /COPY --chown=node:node --from=builder /);
  const surface = imageSurfaceOf({ changedFiles: ["server/tide-gate.js"], dockerfileText });
  assert.equal(surface.relevant, true);
  assert.deepEqual(surface.matches, [{ file: "server/tide-gate.js", rule: "final-copy" }]);
});

// ── digest: temporary index covers uncommitted bytes, only image files ──────

test("worktree digest is content-addressed and ignores non-image files", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-image-probe-"));
  try {
    execFileSync("git", ["init", "-q", dir]);
    fs.writeFileSync(path.join(dir, "Dockerfile"), DOCKERFILE);
    fs.mkdirSync(path.join(dir, "server"));
    fs.writeFileSync(path.join(dir, "server", "tide-gate.js"), "v1\n");
    fs.writeFileSync(path.join(dir, "notes.md"), "v1\n");
    const first = worktreeImageDigestOf({ cwd: dir });
    assert.match(first, /^[0-9a-f]{64}$/);

    fs.writeFileSync(path.join(dir, "notes.md"), "changed\n");
    assert.equal(worktreeImageDigestOf({ cwd: dir }), first);

    fs.writeFileSync(path.join(dir, "server", "tide-gate.js"), "v2\n");
    assert.notEqual(worktreeImageDigestOf({ cwd: dir }), first);

    // Probing with a temporary index must not stage anything in the repo index.
    assert.equal(execFileSync("git", ["-C", dir, "status", "--porcelain"], { encoding: "utf8" }).trim(),
      "?? Dockerfile\n?? notes.md\n?? server/");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ── ledger: the reader the gate uses returns the recorded verdict by digest ─

test("wave event helpers bind request and verdict to the same sourceDigest", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-image-ledger-"));
  try {
    configureWaveLedgerDb(path.join(dir, "fleets.db"));
    recordWaveEvent("drive", IMAGE_GATE_REQUESTED,
      { changeId: CHANGE, sourceDigest: DIGEST, snapshotDigest: "b".repeat(64), runId: "run-1" });
    recordWaveEvent("drive", IMAGE_GATE_VERDICT,
      { sourceDigest: DIGEST, conclusion: "success", runId: "run-1" });
    assert.equal(imageGateRequestFor(DIGEST).snapshotDigest, "b".repeat(64));
    assert.equal(latestImageGateVerdict(DIGEST).conclusion, "success");
    assert.equal(latestImageGateVerdict("c".repeat(64)), null);
    assert.equal(imageGateRequestFor("c".repeat(64)), null);
  } finally {
    closeWaveDb();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
