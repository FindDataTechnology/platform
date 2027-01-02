// Unit tests: lib/goal-loop-deploy.js — L4 staging/canary deployment runner.
// Uses a real local HTTP server for health proof and a scripted runCommand so
// phase ordering, exact-SHA matching, rollback and failure reasons are pinned
// without touching any real staging service.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { runGoalDeployment } from "./goal-loop-deploy.js";

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, url: `http://127.0.0.1:${port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

test("runGoalDeployment: staging + 10% canary succeeds only after exact-SHA health proof", async () => {
  const state = { staging: "old-sha", canary: "old-sha" };
  const { server, url } = await listen((req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (path === "/staging/health") return json(res, 200, { ok: true, buildSha: state.staging });
    if (path === "/canary/health") return json(res, 200, { ok: true, buildSha: state.canary });
    return json(res, 404, { ok: false });
  });
  try {
    const sha = "a".repeat(40);
    const calls = [];
    const runCommand = async (cmd, { env }) => {
      calls.push({ cmd, phase: env.FACET_DEPLOY_PHASE, percent: env.FACET_DEPLOY_CANARY_PERCENT, sha: env.FACET_DEPLOY_SHA, expected: env.FACET_DEPLOY_EXPECTED_SHA });
      if (cmd === "deploy") {
        if (env.FACET_DEPLOY_PHASE === "staging") state.staging = env.FACET_DEPLOY_SHA;
        if (env.FACET_DEPLOY_PHASE === "canary") state.canary = env.FACET_DEPLOY_SHA;
        return { ok: true, exitCode: 0, outputTail: "deployed", durationMs: 1 };
      }
      if (cmd === "rollback") return { ok: true, exitCode: 0 };
      return { ok: false, exitCode: 127, error: `unexpected command ${cmd}` };
    };
    const record = await runGoalDeployment({
      deployment: {
        environment: "staging",
        deployCommand: "deploy",
        rollbackCommand: "rollback",
        healthUrl: `${url}/staging/health`,
        healthShaField: "buildSha",
        timeoutMs: 5000,
        healthTimeoutMs: 1000,
        canary: { percent: 10, healthUrl: `${url}/canary/health` },
      },
      sha,
      taskId: "task-1",
      goalId: "goal-l4",
      roundId: "goal-l4:r1",
      candidateId: "c1",
      runCommand,
      env: {},
      pollMs: 10,
    });
    assert.equal(record.status, "green");
    assert.equal(record.reason, "staging_canary_active");
    assert.equal(record.sha, sha);
    assert.deepEqual(record.phases.map((p) => p.name), ["staging", "canary"]);
    assert.equal(record.phases[0].ok, true);
    assert.equal(record.phases[0].health.checks[0].ok, true);
    assert.equal(record.phases[0].health.checks[0].observedSha, sha);
    assert.equal(record.phases[1].percent, 10);
    assert.equal(record.phases[1].health.checks[0].observedSha, sha);
    assert.deepEqual(record.canary, { enabled: true, percent: 10, active: true, promoted: false });
    assert.equal(record.rollback, null);
    assert.deepEqual(calls.map((c) => c.phase), ["staging", "canary"]);
    assert.deepEqual(calls.map((c) => c.percent), ["0", "10"]);
    assert.ok(calls.every((c) => c.sha === sha && c.expected === sha));
  } finally {
    await closeServer(server);
  }
});

test("runGoalDeployment: canary promote runs after canary health and re-checks exact SHA", async () => {
  const state = { staging: null, canary: null };
  const { server, url } = await listen((req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (path === "/health") return json(res, 200, { ok: true, buildSha: state.staging });
    if (path === "/canary") return json(res, 200, { ok: true, buildSha: state.canary });
    return json(res, 404, { ok: false });
  });
  try {
    const sha = "b".repeat(40);
    const phases = [];
    const runCommand = async (_cmd, { env }) => {
      phases.push(`${env.FACET_DEPLOY_PHASE}:${env.FACET_DEPLOY_CANARY_PERCENT}`);
      if (env.FACET_DEPLOY_PHASE === "staging") state.staging = sha;
      if (env.FACET_DEPLOY_PHASE === "canary") state.canary = sha;
      if (env.FACET_DEPLOY_PHASE === "promote") state.staging = sha;
      return { ok: true, exitCode: 0 };
    };
    const record = await runGoalDeployment({
      deployment: {
        environment: "staging",
        deployCommand: "deploy",
        healthUrl: `${url}/health`,
        healthShaField: "buildSha",
        timeoutMs: 5000,
        healthTimeoutMs: 1000,
        canary: {
          percent: 25,
          healthUrl: `${url}/canary`,
          promoteCommand: "promote",
        },
      },
      sha,
      runCommand,
      env: {},
      pollMs: 10,
    });
    assert.equal(record.status, "green");
    assert.equal(record.reason, "staging_canary_promoted");
    assert.equal(record.canary.promoted, true);
    assert.deepEqual(record.phases.map((p) => p.name), ["staging", "canary", "promote"]);
    assert.equal(record.phases[2].percent, 100);
    assert.deepEqual(phases, ["staging:0", "canary:25", "promote:100"]);
  } finally {
    await closeServer(server);
  }
});

test("runGoalDeployment: health SHAs that never match the exact commit fail and roll back", async () => {
  const { server, url } = await listen((_req, res) => json(res, 200, { ok: true, buildSha: "stale-sha" }));
  try {
    const calls = [];
    const runCommand = async (cmd, { env }) => {
      calls.push({ cmd, phase: env.FACET_DEPLOY_PHASE, failedPhase: env.FACET_DEPLOY_FAILED_PHASE ?? null, percent: env.FACET_DEPLOY_CANARY_PERCENT });
      return { ok: true, exitCode: 0 };
    };
    const started = Date.now();
    const record = await runGoalDeployment({
      deployment: {
        environment: "staging",
        deployCommand: "deploy",
        rollbackCommand: "rollback",
        healthUrl: `${url}/api/health`,
        healthShaField: "buildSha",
        timeoutMs: 5000,
        healthTimeoutMs: 160,
      },
      sha: "c".repeat(40),
      runCommand,
      env: {},
      pollMs: 20,
    });
    assert.ok(Date.now() - started >= 100, "health gate actually polled until timeout");
    assert.equal(record.status, "failed");
    assert.equal(record.reason, "staging_health_failed");
    assert.match(record.error, /expected buildSha=c{40}/);
    const staging = record.phases[0];
    assert.equal(staging.ok, true);
    assert.equal(staging.health.ok, false);
    const check = staging.health.checks[0];
    assert.equal(check.ok, false);
    assert.equal(check.matched, false);
    assert.equal(check.observedSha, "stale-sha");
    assert.ok(check.attempts >= 2);
    assert.equal(record.rollback.attempted, true);
    assert.equal(record.rollback.ok, true);
    assert.equal(record.rollback.failedPhase, "staging_health");
    assert.deepEqual(calls.map((c) => c.phase), ["staging", "rollback"]);
    assert.equal(calls[1].failedPhase, "staging_health");
  } finally {
    await closeServer(server);
  }
});

test("runGoalDeployment: deploy command failure rolls back without running health; canary failure uses canary rollback", async () => {
  const healthHits = [];
  const { server, url } = await listen((req, res) => {
    healthHits.push(req.url);
    json(res, 200, { ok: true, buildSha: "e".repeat(40) });
  });
  try {
    const sha = "e".repeat(40);
    const calls = [];
    const failDeploy = async (cmd, { env }) => {
      calls.push({ cmd, phase: env.FACET_DEPLOY_PHASE });
      if (env.FACET_DEPLOY_PHASE === "staging") return { ok: false, exitCode: 23, outputTail: "boom" };
      return { ok: true, exitCode: 0 };
    };
    const failed = await runGoalDeployment({
      deployment: {
        environment: "staging",
        deployCommand: "deploy",
        rollbackCommand: "rollback",
        healthUrl: `${url}/health`,
        timeoutMs: 5000,
        healthTimeoutMs: 1000,
      },
      sha,
      runCommand: failDeploy,
      env: {},
      pollMs: 10,
    });
    assert.equal(failed.status, "failed");
    assert.equal(failed.reason, "staging_deploy_failed");
    assert.equal(failed.phases.length, 1);
    assert.equal(failed.phases[0].exitCode, 23);
    assert.equal(failed.rollback.attempted, true);
    assert.deepEqual(calls.map((c) => c.phase), ["staging", "rollback"]);
    assert.equal(healthHits.length, 0);

    // Canary health fails: staging is healthy, canary never reports the new sha.
    const state = { staging: null, canary: "old" };
    const second = await listen((req, res) => {
      const path = new URL(req.url, "http://127.0.0.1").pathname;
      if (path === "/staging") return json(res, 200, { ok: true, buildSha: state.staging });
      if (path === "/canary") return json(res, 200, { ok: true, buildSha: state.canary });
      json(res, 404, { ok: false });
    });
    try {
      const calls2 = [];
      const run2 = async (cmd, { env }) => {
        calls2.push({ cmd, phase: env.FACET_DEPLOY_PHASE });
        if (cmd === "deploy" && env.FACET_DEPLOY_PHASE === "staging") state.staging = env.FACET_DEPLOY_SHA;
        if (cmd === "deploy" && env.FACET_DEPLOY_PHASE === "canary") state.canary = "old-but-bad";
        return { ok: true, exitCode: 0 };
      };
      const canaryFailed = await runGoalDeployment({
        deployment: {
          environment: "staging",
          deployCommand: "deploy",
          rollbackCommand: "rollback-staging",
          healthUrl: `${second.url}/staging`,
          timeoutMs: 5000,
          healthTimeoutMs: 120,
          canary: { percent: 5, healthUrl: `${second.url}/canary`, rollbackCommand: "rollback-canary" },
        },
        sha,
        runCommand: run2,
        env: {},
        pollMs: 20,
      });
      assert.equal(canaryFailed.status, "failed");
      assert.equal(canaryFailed.reason, "canary_health_failed");
      assert.equal(canaryFailed.canary.active, false);
      assert.equal(canaryFailed.rollback.command, "rollback-canary");
      assert.equal(canaryFailed.rollback.failedPhase, "canary_health");
      assert.deepEqual(calls2.map((c) => `${c.cmd}:${c.phase}`), ["deploy:staging", "deploy:canary", "rollback-canary:rollback"]);
    } finally {
      await closeServer(second.server);
    }
  } finally {
    await closeServer(server);
  }
});

test("runGoalDeployment: healthCommand receives expected SHA and gates deployment", async () => {
  const seen = [];
  const runCommand = async (cmd, { env }) => {
    seen.push({ cmd, phase: env.FACET_DEPLOY_PHASE, expected: env.FACET_DEPLOY_EXPECTED_SHA });
    if (cmd === "health-check") return { ok: env.FACET_DEPLOY_EXPECTED_SHA === "f".repeat(40), exitCode: 0 };
    return { ok: true, exitCode: 0 };
  };
  const ok = await runGoalDeployment({
    deployment: {
      environment: "staging",
      deployCommand: "deploy",
      healthCommand: "health-check",
      timeoutMs: 5000,
      healthTimeoutMs: 1000,
    },
    sha: "f".repeat(40),
    runCommand,
    env: {},
  });
  assert.equal(ok.status, "green");
  assert.deepEqual(seen.map((s) => `${s.cmd}:${s.phase}`), ["deploy:staging", "health-check:staging"]);
  assert.equal(ok.phases[0].health.checks[0].type, "command");
  assert.equal(ok.phases[0].health.checks[0].ok, true);

  const bad = await runGoalDeployment({
    deployment: {
      environment: "staging",
      deployCommand: "deploy",
      healthCommand: "health-check",
      rollbackCommand: "rollback",
      timeoutMs: 5000,
      healthTimeoutMs: 1000,
    },
    sha: "0".repeat(40),
    runCommand,
    env: {},
  });
  assert.equal(bad.status, "failed");
  assert.equal(bad.reason, "staging_health_failed");
  assert.equal(bad.rollback.attempted, true);
});
