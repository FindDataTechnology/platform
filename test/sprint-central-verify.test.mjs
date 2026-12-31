import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveCentralVerify, parseVerifierJson, runCentralVerify } from "../lib/sprint-central-verify.js";
import { verifyWithGitHubPreview, buildPreviewRef, safeRefPart } from "../scripts/tide-sprint-central-verify.mjs";

test("resolveCentralVerify opts in only when the mode declares centralVerify", () => {
  assert.equal(resolveCentralVerify({ modeExecution: {} }), null);
  const cfg = resolveCentralVerify({
    modeExecution: { centralVerify: { command: "node verify.mjs", timeoutMs: 120000, batchSize: 4, required: true } },
  });
  assert.deepEqual(cfg, { command: "node verify.mjs", timeoutMs: 120000, batchSize: 4, required: true, source: "mode" });
  const overridden = resolveCentralVerify({
    modeExecution: { centralVerify: { command: "node verify.mjs", batchSize: 3 } },
    flags: { "verify-command": "npm run verify" },
  });
  assert.equal(overridden.command, "npm run verify");
  assert.equal(overridden.source, "flag");
  assert.equal(overridden.batchSize, 3);
});

test("parseVerifierJson accepts the last JSON line emitted after human logs", () => {
  assert.deepEqual(parseVerifierJson("log line\n{\"ok\":true,\"runId\":7}\n"), { ok: true, runId: 7 });
  assert.deepEqual(parseVerifierJson("{\"a\":1}\n{\"b\":2}\n"), { b: 2 });
  assert.equal(parseVerifierJson("no json here"), null);
});

test("runCentralVerify records green, red, timeout and JSON-declared failure without fabricating green", async () => {
  let t = 1_000;
  const now = () => t;
  const green = await runCentralVerify({
    sprintId: "s1",
    batchId: "b1",
    packetIds: ["pkt-001", "pkt-002"],
    worktree: "/tmp/work",
    verifiedCommit: "abc123",
    command: "node scripts/tide-sprint-central-verify.mjs",
    timeoutMs: 60000,
    env: { PATH: process.env.PATH },
    runner: async ({ env }) => {
      assert.equal(env.TIDE_SPRINT_ID, "s1");
      assert.equal(env.TIDE_SPRINT_PACKET_IDS, "pkt-001,pkt-002");
      t += 1500;
      return { ok: true, status: 0, timedOut: false, stdout: "human log\n{\"schema\":\"tide-sprint-central-verify/1\",\"ok\":true,\"runId\":99,\"conclusion\":\"success\"}\n", stderr: "" };
    },
    now,
  });
  assert.equal(green.status, "passed");
  assert.equal(green.ok, true);
  assert.equal(green.exitCode, 0);
  assert.equal(green.verifier.runId, 99);
  assert.equal(green.durationMs, 1500);
  assert.equal(green.packetIds.length, 2);

  const red = await runCentralVerify({
    command: "false",
    worktree: "/tmp/work",
    runner: async () => ({ ok: false, status: 1, timedOut: false, stdout: "partial", stderr: "unit test failed" }),
    now,
  });
  assert.equal(red.status, "failed");
  assert.equal(red.ok, false);
  assert.match(red.outputTail, /unit test failed/);

  const timedOut = await runCentralVerify({
    command: "sleep 999",
    worktree: "/tmp/work",
    runner: async () => ({ ok: false, status: null, timedOut: true, stdout: "", stderr: "" }),
    now,
  });
  assert.equal(timedOut.status, "timeout");
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);

  const jsonRed = await runCentralVerify({
    command: "verifier",
    worktree: "/tmp/work",
    runner: async () => ({ ok: true, status: 0, timedOut: false, stdout: "{\"ok\":false,\"conclusion\":\"failure\"}", stderr: "" }),
    now,
  });
  assert.equal(jsonRed.ok, false);
  assert.equal(jsonRed.status, "failed");
});

function fakePreviewRun({ repoRoot, sprintId, batchId, failAt = null, red = false, timeout = false }) {
  const ref = buildPreviewRef({ sprintId, batchId });
  const snapshotDir = path.join(repoRoot, "dist-opensource", "preview", safeRefPart(ref, "preview"));
  const calls = [];
  let t = 0;
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    const joined = args.join(" ");
    if (joined.includes("make-public-snapshot.mjs")) {
      if (failAt === "snapshot") return { ok: false, status: 1, timedOut: false, stdout: "", stderr: "leak found" };
      fs.mkdirSync(path.join(snapshotDir, ".git"), { recursive: true });
      return { ok: true, status: 0, timedOut: false, stdout: "snapshot ok", stderr: "" };
    }
    if (args[0] === "-C" && args[2] === "rev-parse" && args[3] === "HEAD" && args[1] === repoRoot) {
      return { ok: true, status: 0, timedOut: false, stdout: "verified123\n", stderr: "" };
    }
    if (args[0] === "-C" && args[2] === "rev-parse" && args[3] === "HEAD" && args[1] !== repoRoot) {
      return { ok: true, status: 0, timedOut: false, stdout: "snapshot123\n", stderr: "" };
    }
    if (args.includes("clone") || args.includes("set-url") || args.includes("update-ref") || args.includes("push")) {
      if (failAt === "push" && args.includes("push")) return { ok: false, status: 1, timedOut: false, stdout: "", stderr: "rejected" };
      return { ok: true, status: 0, timedOut: false, stdout: "", stderr: "" };
    }
    if (cmd === "gh" && args[0] === "workflow" && args[1] === "run") {
      if (failAt === "dispatch") return { ok: false, status: 1, timedOut: false, stdout: "", stderr: "workflow not found" };
      return { ok: true, status: 0, timedOut: false, stdout: "", stderr: "" };
    }
    if (cmd === "gh" && args[0] === "run" && args[1] === "list") {
      return {
        ok: true,
        status: 0,
        timedOut: false,
        stdout: JSON.stringify([{ databaseId: 77, headSha: "snapshot123", status: "queued", conclusion: null, url: "https://github.com/FindDataTechnology/platform/actions/runs/77", event: "workflow_dispatch" }]),
        stderr: "",
      };
    }
    if (cmd === "gh" && args[0] === "run" && args[1] === "view") {
      if (timeout) return { ok: true, status: 0, timedOut: false, stdout: JSON.stringify({ status: "in_progress", conclusion: null, url: "u", jobs: [] }), stderr: "" };
      return {
        ok: true,
        status: 0,
        timedOut: false,
        stdout: JSON.stringify({
          status: "completed",
          conclusion: red ? "failure" : "success",
          url: "https://github.com/FindDataTechnology/platform/actions/runs/77",
          jobs: [{ name: "unit", status: "completed", conclusion: red ? "failure" : "success" }],
        }),
        stderr: "",
      };
    }
    if (cmd === "gh" && args[0] === "run" && args[1] === "cancel") return { ok: true, status: 0, timedOut: false, stdout: "", stderr: "" };
    return { ok: true, status: 0, timedOut: false, stdout: "", stderr: "" };
  };
  return {
    run,
    calls,
    now: () => (t += 1000),
    sleep: async (ms) => { t += Math.max(ms, 1000); },
  };
}

test("verifyWithGitHubPreview passes with a real workflow conclusion and cleans up preview refs", async () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "central-verify-repo-"));
  try {
    fs.mkdirSync(path.join(repoRoot, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "scripts", "make-public-snapshot.mjs"), "// fixture\n");
    const fake = fakePreviewRun({ repoRoot, sprintId: "sprint-1", batchId: "b-1" });
    const evidence = await verifyWithGitHubPreview({
      repoRoot,
      sprintId: "sprint-1",
      batchId: "b-1",
      repo: "FindDataTechnology/platform",
      timeoutMs: 300000,
      env: process.env,
      run: fake.run,
      now: fake.now,
      sleep: fake.sleep,
      pollMs: 1000,
    });
    assert.equal(evidence.ok, true, JSON.stringify(evidence));
    assert.equal(evidence.status, "passed");
    assert.equal(evidence.provider, "github-actions");
    assert.equal(evidence.runId, 77);
    assert.equal(evidence.runUrl, "https://github.com/FindDataTechnology/platform/actions/runs/77");
    assert.equal(evidence.jobs[0].conclusion, "success");
    assert.equal(evidence.verifiedCommit, "verified123");
    assert.equal(evidence.snapshotCommit, "snapshot123");
    assert.ok(fake.calls.some((c) => c[0] === "gh" && c.join(" ").includes("workflow run ci.yml")), "default dispatch uses the full ci.yml workflow");
    assert.ok(fake.calls.some((c) => c.includes("push") && c.includes("--delete")), "preview branch is deleted");
    assert.ok(fake.calls.some((c) => c.includes("update-ref") && c.includes("-d")), "local preview ref is deleted");
    assert.equal(fs.existsSync(path.join(repoRoot, "dist-opensource", "preview", safeRefPart(evidence.ref, "preview"))), false, "snapshot dir removed");
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("verifyWithGitHubPreview reports red CI, snapshot failure, dispatch failure and timeout without local green fallback", async () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "central-verify-repo-"));
  try {
    fs.mkdirSync(path.join(repoRoot, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "scripts", "make-public-snapshot.mjs"), "// fixture\n");
    const runCase = async (opts) => {
      const fake = fakePreviewRun({ repoRoot, sprintId: "s2", batchId: opts.batchId, ...opts });
      return verifyWithGitHubPreview({
        repoRoot,
        sprintId: "s2",
        batchId: opts.batchId,
        timeoutMs: opts.timeoutMs ?? 300000,
        env: process.env,
        run: fake.run,
        now: fake.now,
        sleep: fake.sleep,
        pollMs: 1000,
      });
    };
    const red = await runCase({ batchId: "red", red: true });
    assert.equal(red.ok, false);
    assert.equal(red.status, "failed");
    assert.equal(red.conclusion, "failure");
    assert.equal(red.error.code, "CI_RED");

    const snapFail = await runCase({ batchId: "snap", failAt: "snapshot" });
    assert.equal(snapFail.ok, false);
    assert.equal(snapFail.status, "error");
    assert.equal(snapFail.error.code, "SNAPSHOT_FAILED");

    const pushFail = await runCase({ batchId: "push", failAt: "push" });
    assert.equal(pushFail.ok, false);
    assert.equal(pushFail.error.code, "PREVIEW_PUSH_FAILED");

    const dispatchFail = await runCase({ batchId: "dispatch", failAt: "dispatch" });
    assert.equal(dispatchFail.ok, false);
    assert.equal(dispatchFail.error.code, "CI_DISPATCH_FAILED");

    const timedOut = await runCase({ batchId: "timeout", timeout: true, timeoutMs: 120000 });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.status, "timeout");
    assert.equal(timedOut.error.code, "CI_TIMEOUT");
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});
test("verifyWithGitHubPreview auto-ingests verification evidence before preview cleanup and reports verificationIngest", async () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "central-verify-repo-"));
  try {
    fs.mkdirSync(path.join(repoRoot, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, "verification"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "scripts", "make-public-snapshot.mjs"), "// fixture\n");
    fs.writeFileSync(path.join(repoRoot, "verification", "verification.yaml"), "schema: tide-verification-manifest/1\n");
    const evidenceRoot = path.join(repoRoot, "facet-evidence");
    const fake = fakePreviewRun({ repoRoot, sprintId: "s-auto", batchId: "b-auto" });
    let seen = null;
    let orderAtIngest = null;
    const ingestVerification = async (opts) => {
      seen = opts;
      orderAtIngest = fake.calls.length;
      assert.equal(fs.existsSync(path.join(evidenceRoot, "tide-verification-ci-77", "bundle.json")), false);
      fs.mkdirSync(path.join(evidenceRoot, "tide-verification-ci-77"), { recursive: true });
      fs.writeFileSync(path.join(evidenceRoot, "tide-verification-ci-77", "bundle.json"), "{}");
      return {
        ok: true,
        verdict: "pass",
        iteration: { iterationId: "ci-77", bundle: { customerVisible: true } },
        evidenceCopyDir: path.join(evidenceRoot, "tide-verification-ci-77"),
      };
    };
    const evidence = await verifyWithGitHubPreview({
      repoRoot,
      sprintId: "s-auto",
      batchId: "b-auto",
      repo: "FindDataTechnology/platform",
      timeoutMs: 300000,
      env: { ...process.env, FACET_EVIDENCE_DIR: evidenceRoot },
      run: fake.run,
      now: fake.now,
      sleep: fake.sleep,
      pollMs: 1000,
      ingestVerification,
    });
    assert.equal(evidence.ok, true, JSON.stringify(evidence));
    assert.ok(seen, "ingestVerification must be called when verification.yaml exists");
    assert.equal(seen.repo, "FindDataTechnology/platform");
    assert.equal(seen.runId, 77);
    assert.equal(seen.commit, "snapshot123");
    assert.equal(seen.workspace, repoRoot);
    assert.equal(seen.iterationId, "ci-77");
    assert.equal(seen.updateWorkspace, false);
    assert.equal(seen.evidenceRoot, evidenceRoot);
    assert.deepEqual(evidence.verificationIngest, {
      ok: true,
      iterationId: "ci-77",
      evidenceCopyDir: path.join(evidenceRoot, "tide-verification-ci-77"),
      verdict: "pass",
      customerVisible: true,
    });
    const deleteIndex = fake.calls.findIndex((c) => c.includes("--delete"));
    assert.ok(deleteIndex >= 0, "preview branch cleanup still happens");
    assert.ok(orderAtIngest <= deleteIndex, "ingest must run before the preview branch is deleted");
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});

test("verifyWithGitHubPreview fails closed when automatic verification ingest throws or yields a non-pass verdict", async () => {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), "central-verify-repo-"));
  try {
    fs.mkdirSync(path.join(repoRoot, "scripts"), { recursive: true });
    fs.mkdirSync(path.join(repoRoot, "verification"), { recursive: true });
    fs.writeFileSync(path.join(repoRoot, "scripts", "make-public-snapshot.mjs"), "// fixture\n");
    fs.writeFileSync(path.join(repoRoot, "verification", "verification.yaml"), "schema: tide-verification-manifest/1\n");

    const runIngestCase = async (batchId, ingestVerification) => {
      const fake = fakePreviewRun({ repoRoot, sprintId: "s-auto", batchId });
      return {
        fake,
        evidence: await verifyWithGitHubPreview({
          repoRoot,
          sprintId: "s-auto",
          batchId,
          timeoutMs: 300000,
          env: { ...process.env, FACET_EVIDENCE_DIR: "/tmp/facet-evidence-test" },
          run: fake.run,
          now: fake.now,
          sleep: fake.sleep,
          pollMs: 1000,
          ingestVerification,
        }),
      };
    };

    const thrown = await runIngestCase("throw", async () => {
      throw new Error("gh run download failed: artifact expired");
    });
    assert.equal(thrown.evidence.ok, false);
    assert.equal(thrown.evidence.status, "failed");
    assert.equal(thrown.evidence.error.code, "VERIFICATION_INGEST_FAILED");
    assert.match(thrown.evidence.error.message, /artifact expired/);
    assert.equal(thrown.evidence.verificationIngest.ok, false);
    assert.equal(thrown.evidence.verificationIngest.iterationId, "ci-77");
    assert.ok(thrown.fake.calls.some((c) => c.includes("--delete")), "preview branch still cleaned up on ingest failure");

    const blocked = await runIngestCase("blocked", async () => ({
      ok: false,
      verdict: "blocked",
      iteration: { iterationId: "ci-77", bundle: { customerVisible: false } },
      evidenceCopyDir: "/tmp/facet-evidence-test/tide-verification-ci-77",
    }));
    assert.equal(blocked.evidence.ok, false);
    assert.equal(blocked.evidence.error.code, "VERIFICATION_INGEST_FAILED");
    assert.equal(blocked.evidence.verificationIngest.ok, false);
    assert.equal(blocked.evidence.verificationIngest.verdict, "blocked");
    assert.equal(blocked.evidence.verificationIngest.customerVisible, false);

    let redIngestCalled = false;
    const fakeRed = fakePreviewRun({ repoRoot, sprintId: "s-auto", batchId: "red-with-manifest", red: true });
    const redEvidence = await verifyWithGitHubPreview({
      repoRoot,
      sprintId: "s-auto",
      batchId: "red-with-manifest",
      timeoutMs: 300000,
      env: { ...process.env, FACET_EVIDENCE_DIR: "/tmp/facet-evidence-test" },
      run: fakeRed.run,
      now: fakeRed.now,
      sleep: fakeRed.sleep,
      pollMs: 1000,
      ingestVerification: async () => { redIngestCalled = true; return { ok: true, verdict: "pass" }; },
    });
    assert.equal(redEvidence.ok, false);
    assert.equal(redEvidence.error.code, "CI_RED");
    assert.equal(redIngestCalled, false, "red CI must not trigger verification ingest");
  } finally {
    fs.rmSync(repoRoot, { recursive: true, force: true });
  }
});
