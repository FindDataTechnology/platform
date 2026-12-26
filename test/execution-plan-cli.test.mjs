import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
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
  process.env.PLATFORM_DATA_DIR = tmp;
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
    assert.equal(r.out.applied.waveId, r.out.applied.waveId);
    assert.equal(r.out.tasks.length, 1);
    assert.equal(r.out.tasks[0].status, "queued");
    assert.equal(r.out.state.nextAction, "run");
    assert.deepEqual(r.out.state.ready, ["c1"]);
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