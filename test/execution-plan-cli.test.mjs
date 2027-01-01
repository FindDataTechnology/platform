import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { planMain } from "../facet/cli/plan-commands.mjs";
import { readExecutionPlanRecord } from "../lib/execution-plan-store.js";

async function runCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  const code = await planMain(argv, {
    ...deps,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  });
  const parsed = out.length ? JSON.parse(out[out.length - 1]) : null;
  const parsedErr = errs.length ? JSON.parse(errs[errs.length - 1]) : null;
  return { code, out: parsed, err: parsedErr, rawOut: out, rawErr: errs };
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2), "utf8");
  return file;
}

function cliPlan(over = {}) {
  return {
    schema: "execution-plan/1",
    planId: "cli-plan",
    goalId: "cli-goal",
    title: "CLI plan",
    objective: "Exercise facet plan CLI",
    acceptance: ["node --test test/execution-plan.test.mjs"],
    executionMode: "single_session",
    roles: [
      {
        id: "implementer",
        kind: "implementer",
        capabilities: ["edit-code"],
        permissions: [{ resource: "repo:test", actions: ["read", "update"] }],
      },
    ],
    cards: [
      {
        id: "c1", title: "Edit test", kind: "implement", role: "implementer",
        approach: "change test/x.js", files: ["test/x.js"],
        acceptance: [{ id: "a1", kind: "command-succeeds", target: "node --test" }],
        needs: [],
      },
    ],
    merge: { mode: "none" },
    budget: { maxConcurrent: 1, maxRounds: 3 },
    ...over,
  };
}

test("facet plan validate / dry-run / propose / list / show / apply / status work end-to-end", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-cli-"));
  const storeDir = path.join(tmp, "plans");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo, { recursive: true });
    const goalFile = writeJson(path.join(tmp, "goal.json"), {
    goalId: "cli-goal",
    title: "CLI goal",
    objective: "Exercise facet plan CLI",
    acceptance: ["node --test"],
    files: ["test/x.js"],
  });
  const planFile = writeJson(path.join(tmp, "plan.json"), cliPlan());

  try {
    let r = await runCli(["validate", "--file", planFile], { dir: storeDir });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.valid, true);
    assert.equal(r.out.planId, "cli-plan");

    const badFile = writeJson(path.join(tmp, "bad.json"), { schema: "execution-plan/1" });
    r = await runCli(["validate", "--file", badFile], { dir: storeDir });
    assert.equal(r.code, 1);
    assert.equal(r.out.ok, false);
    assert.ok(r.out.errors.length > 0);

    let runnerCalls = 0;
    r = await runCli(["propose", "--file", goalFile, "--repo", repo, "--dry-run"], { dir: storeDir });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.dryRun, true);
    assert.match(r.out.prompt, /execution-plan\/1/);
    assert.equal(runnerCalls, 0);

    r = await runCli(["propose", "--file", goalFile, "--repo", repo, "--out", path.join(tmp, "out-plan.json")], {
      dir: storeDir,
      runner: () => {
        runnerCalls += 1;
        return "```json\n" + JSON.stringify(cliPlan()) + "\n```";
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(runnerCalls, 1);
    assert.equal(r.out.planId, "cli-plan");
    assert.equal(r.out.saved, true);
    assert.ok(fs.existsSync(r.out.planPath));
    assert.ok(fs.existsSync(path.join(tmp, "out-plan.json")));
    assert.equal(readExecutionPlanRecord("cli-plan", { dir: storeDir }).plan.planId, "cli-plan");

    r = await runCli(["list"], { dir: storeDir });
    assert.equal(r.code, 0);
    assert.equal(r.out.count, 1);
    assert.equal(r.out.plans[0].planId, "cli-plan");

    r = await runCli(["show", "--id", "cli-plan"], { dir: storeDir });
    assert.equal(r.code, 0);
    assert.equal(r.out.plan.planId, "cli-plan");
    assert.equal(r.out.applied, null);

    const dbPath = path.join(tmp, "tide.db");
    r = await runCli(["apply", "--id", "cli-plan", "--repo", repo, "--base", "abc123", "--branch", "feat/cli", "--db", dbPath, "--capacity", "1"], { dir: storeDir });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.applied.taskIdByCard.c1, "bl-cli-plan--c1");
    assert.equal(r.out.ledgerBackend, "sqlite");

    r = await runCli(["apply", "--id", "cli-plan", "--repo", repo, "--base", "abc123", "--branch", "feat/cli", "--db", dbPath], { dir: storeDir });
    assert.equal(r.code, 1);
    assert.equal(r.out.error.code, "PLAN_ALREADY_APPLIED");

    r = await runCli(["status", "--id", "cli-plan", "--db", dbPath], { dir: storeDir });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.match(r.out.applied.waveId, /^wave-\d{4}-\d{2}-\d{2}-\d{2}$/);
    assert.equal(r.out.tasks.length, 1);
    assert.equal(r.out.tasks[0].status, "queued");
    assert.equal(r.out.state.nextAction, "run");
    assert.deepEqual(r.out.state.ready, ["c1"]);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run proposes, saves and applies in one command", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-run-"));
  const storeDir = path.join(tmp, "plans");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo, { recursive: true });
    const goalFile = writeJson(path.join(tmp, "goal.json"), {
    goalId: "cli-goal",
    title: "CLI goal",
    objective: "Exercise facet plan CLI",
    acceptance: ["node --test"],
    files: ["test/x.js"],
  });
  const outFile = path.join(tmp, "out.json");
  const dbPath = path.join(tmp, "tide.db");

  try {
    let runnerCalls = 0;
    const r = await runCli([
      "run", "--file", goalFile, "--repo", repo, "--base", "abc123", "--branch", "feat/cli",
      "--db", dbPath, "--capacity", "1", "--out", outFile,
    ], {
      dir: storeDir,
      runner: () => {
        runnerCalls += 1;
        return "```json\n" + JSON.stringify(cliPlan({ planId: "run-plan" })) + "\n```";
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(runnerCalls, 1);
    assert.equal(r.out.ok, true);
    assert.equal(r.out.planId, "run-plan");
    assert.ok(r.out.applied.waveId, JSON.stringify(r.out));
    assert.equal(r.out.applied.taskIdByCard.c1, "bl-run-plan--c1");
    assert.equal(r.out.applied.baseSha, "abc123");
    assert.equal(r.out.applied.branch, "feat/cli");
    assert.equal(r.out.summary.planId, "run-plan");
    assert.equal(r.out.saved, true);
    assert.equal(r.out.ledgerBackend, "sqlite");
    assert.equal(typeof r.out.updatedAt, "number");
    assert.equal(r.out.out, outFile);
    assert.ok(fs.existsSync(outFile));
    const exportedPlan = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(exportedPlan.planId, "run-plan");
    assert.equal(exportedPlan.cards.length, 1);
    const record = readExecutionPlanRecord("run-plan", { dir: storeDir });
    assert.equal(record.applied.waveId, r.out.applied.waveId);
    assert.equal(record.applied.baseSha, "abc123");
    assert.equal(record.applied.branch, "feat/cli");

    // 已物化的计划再次 run（新 planId 相同）会被 apply 的 PLAN_ALREADY_APPLIED 拦住。
    const again = await runCli([
      "run", "--file", goalFile, "--repo", repo, "--base", "abc123", "--branch", "feat/cli",
      "--db", dbPath, "--capacity", "1",
    ], {
      dir: storeDir,
      runner: () => "```json\n" + JSON.stringify(cliPlan({ planId: "run-plan" })) + "\n```",
    });
    assert.equal(again.code, 1, JSON.stringify(again));
    assert.equal(again.out.ok, false);
    assert.equal(again.out.planId, "run-plan");
    assert.equal(again.out.error.code, "PLAN_ALREADY_APPLIED");
    assert.equal(again.out.summary.planId, "run-plan");
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run forwards --wave/--fleet/--capacity to apply and exports the plan", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-run-flags-"));
  const storeDir = path.join(tmp, "plans");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo, { recursive: true });
    const goalFile = writeJson(path.join(tmp, "goal.json"), {
    goalId: "cli-goal",
    title: "CLI goal",
    objective: "Exercise facet plan CLI",
    acceptance: ["node --test"],
    files: ["test/x.js"],
  });
  const outFile = path.join(tmp, "out-flags.json");
  const dbPath = path.join(tmp, "tide.db");

  try {
    const plan = cliPlan({ planId: "run-flags-plan" });
    const r = await runCli([
      "run", "--file", goalFile, "--repo", repo, "--base", "abc123", "--branch", "feat/cli",
      "--wave", "plan-wave-flags", "--fleet", "plan-fleet-flags", "--db", dbPath,
      "--capacity", "2", "--out", outFile,
    ], {
      dir: storeDir,
      runner: () => "```json\n" + JSON.stringify(plan) + "\n```",
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.planId, "run-flags-plan");
    assert.equal(r.out.applied.waveId, "plan-wave-flags");
    assert.equal(r.out.applied.fleetId, "plan-fleet-flags");
    assert.equal(r.out.summary.planId, "run-flags-plan");
    assert.equal(r.out.out, outFile);
    assert.ok(r.out.planPath && fs.existsSync(r.out.planPath));
    // Dynamic import after PLATFORM_DATA_DIR is bound: a static import of
    // wave-ledger evaluates paths.js at module load, before the throwaway dir
    // exists (test-store-override-ordering). runCli's apply already configured
    // the ledger db via --db, so this reads the same file.
    const { getWaveLedger } = await import("../lib/wave-ledger.js");
    const wave = getWaveLedger("plan-wave-flags");
    assert.equal(wave.capacity, 2);
    assert.equal(wave.fleetId, "plan-fleet-flags");
    const exported = JSON.parse(fs.readFileSync(outFile, "utf8"));
    assert.equal(exported.planId, "run-flags-plan");
    assert.equal(readExecutionPlanRecord("run-flags-plan", { dir: storeDir }).applied.waveId, "plan-wave-flags");
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run rejects invalid --capacity before calling the planner", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-run-cap-"));
  const storeDir = path.join(tmp, "plans");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo, { recursive: true });
    const goalFile = writeJson(path.join(tmp, "goal.json"), {
    goalId: "cli-goal",
    title: "CLI goal",
    objective: "Exercise facet plan CLI",
    acceptance: ["node --test"],
    files: ["test/x.js"],
  });
  const dbPath = path.join(tmp, "tide.db");

  try {
    let runnerCalls = 0;
    const r = await runCli([
      "run", "--file", goalFile, "--repo", repo, "--base", "abc123", "--branch", "feat/cli",
      "--db", dbPath, "--capacity", "99",
    ], {
      dir: storeDir,
      runner: () => {
        runnerCalls += 1;
        return "{}";
      },
    });
    assert.equal(r.code, 2, JSON.stringify(r));
    assert.equal(r.err.error.code, "USAGE");
    assert.match(r.err.error.message, /--capacity/);
    assert.equal(runnerCalls, 0, "USAGE must fail before invoking the AI planner");
    assert.equal(fs.existsSync(dbPath), false, "invalid args must not touch the Tide ledger");
    const listed = await runCli(["list"], { dir: storeDir });
    assert.equal(listed.code, 0);
    assert.equal(listed.out.count, 0, "invalid args must not save a plan record");
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run stops before apply when the planner fails", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-run-fail-"));
  const storeDir = path.join(tmp, "plans");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo, { recursive: true });
    const goalFile = writeJson(path.join(tmp, "goal.json"), {
    goalId: "cli-goal",
    title: "CLI goal",
    objective: "Exercise facet plan CLI",
    acceptance: ["node --test"],
    files: ["test/x.js"],
  });
  const dbPath = path.join(tmp, "tide.db");

  try {
    const baseArgs = [
      "run", "--file", goalFile, "--repo", repo, "--base", "abc123", "--branch", "feat/cli",
      "--db", dbPath, "--capacity", "1",
    ];
    let r = await runCli(baseArgs, {
      dir: storeDir,
      runner: () => { throw new Error("planner boom"); },
    });
    assert.equal(r.code, 1, JSON.stringify(r));
    assert.equal(r.out.ok, false);
    assert.equal(r.out.applied, undefined);
    assert.equal(r.out.error.code, "PLANNER_RUNNER_FAILED");
    assert.equal(fs.existsSync(dbPath), false, "apply must not touch the Tide ledger when propose fails");

    r = await runCli(baseArgs, {
      dir: storeDir,
      runner: () => "this is not a valid execution plan",
    });
    assert.equal(r.code, 1, JSON.stringify(r));
    assert.equal(r.out.ok, false);
    assert.equal(r.out.applied, undefined);
    assert.equal(r.out.error.code, "PLAN_INVALID");
    assert.equal(fs.existsSync(dbPath), false, "apply must not touch the Tide ledger on invalid plan");

    r = await runCli(["list"], { dir: storeDir });
    assert.equal(r.code, 0);
    assert.equal(r.out.count, 0);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run rejects --no-save with USAGE", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-run-nosave-"));
  try {
    let runnerCalls = 0;
    const r = await runCli(["run", "--no-save"], {
      dir: path.join(tmp, "plans"),
      runner: () => {
        runnerCalls += 1;
        return "{}";
      },
    });
    assert.equal(r.code, 2, JSON.stringify(r));
    assert.equal(r.err.error.code, "USAGE");
    assert.match(r.err.error.message, /no-save/);
    assert.equal(runnerCalls, 0);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run --dry-run returns the planner prompt without applying", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-run-dry-"));
  const storeDir = path.join(tmp, "plans");
  const repo = path.join(tmp, "repo");
  fs.mkdirSync(repo, { recursive: true });
  try {
    const goalFile = writeJson(path.join(tmp, "goal.json"), {
      goalId: "cli-goal",
      title: "CLI goal",
      objective: "Exercise facet plan CLI",
      acceptance: ["node --test"],
      files: ["test/x.js"],
    });
    const dbPath = path.join(tmp, "tide.db");
    let runnerCalls = 0;
    const r = await runCli([
      "run", "--file", goalFile, "--repo", repo, "--base", "abc123", "--branch", "feat/cli",
      "--db", dbPath, "--capacity", "1", "--dry-run",
    ], {
      dir: storeDir,
      runner: () => {
        runnerCalls += 1;
        return "{}";
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.dryRun, true);
    assert.match(r.out.prompt, /execution-plan\/1/);
    assert.equal(r.out.planId, undefined);
    assert.equal(runnerCalls, 0);
    assert.equal(fs.existsSync(dbPath), false, "dry-run must not touch the Tide ledger");
    const listed = await runCli(["list"], { dir: storeDir });
    assert.equal(listed.code, 0);
    assert.equal(listed.out.count, 0);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan run is dispatched through the top-level facet CLI", () => {
  const facetScript = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../facet/cli/facet.js");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "facet-exec-plan-cli-top-"));
  const env = { ...process.env, PLATFORM_DATA_DIR: tmp };
  try {
    const help = spawnSync(process.execPath, [facetScript, "plan", "help"], { encoding: "utf8", timeout: 30000, env });
    assert.equal(help.status, 0, help.stderr);
    const usage = JSON.parse(help.stdout.trim());
    assert.ok(usage.usage.some((line) => line.startsWith("facet plan run ")), help.stdout);

    const run = spawnSync(process.execPath, [facetScript, "plan", "run"], { encoding: "utf8", timeout: 30000, env });
    assert.equal(run.status, 2, run.stderr);
    const err = JSON.parse(run.stderr.trim());
    assert.equal(err.error.code, "USAGE");
    assert.doesNotMatch(err.error.message, /unknown plan subcommand/);
  } finally {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* best-effort */ }
  }
});

test("facet plan usage errors return exit code 2", async () => {
  let r = await runCli(["nope"], {});
  assert.equal(r.code, 2);
  assert.equal(r.err.error.code, "USAGE");
  r = await runCli(["show"], {});
  assert.equal(r.code, 2);
  assert.equal(r.err.error.code, "USAGE");
});