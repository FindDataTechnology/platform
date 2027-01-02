import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { sprintMain, packetWhitespaceFailure, spawnFacetTurn, packetDiffBase, commitPacketWorktree } from "../facet/cli/sprint-commands.mjs";
import { appendCiRun, integrationHeadSha } from "../lib/tide-ci-release.js";
import { TIDE_ACP_STARTUP_TIMEOUT_MS_DEFAULT, withTideAcpStartupTimeout } from "../lib/tide-acp-env.js";
import { selectSprintCandidates, runSessionWithQuotaContinue, parseSprintResult, resolveSprintName, buildPacketPrompt, classifySprintFailure, failureInfoOfPacket } from "../lib/facet-sprint.js";
import { applyProjectPattern, auditProjectPattern } from "../lib/domain-pattern-rollout.js";
import { acquireLease, sweepOrphanLeases } from "../lib/tide-worktree-lease.js";

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../facet/cli/facet.js");

const EMPTY_DEV_MODES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-test-empty-modes-"));

function runCli(argv, deps = {}) {
  const out = [];
  const errs = [];
  // Tests should not depend on the host disk: default the low-disk threshold
  // to 0 unless the test explicitly injects its own disk-policy env.
  // Temp test repos intentionally carry no modes/ directory; pin an empty
  // modes dir so the runtime's built-in fallback does not change fixtures
  // that assert a no-mode sprint (no doc gate, no auto-integrate).
  const env = deps.env ?? { ...process.env };
  if (!env.TIDE_DEV_MODES_DIR && !env.FACET_DEV_MODES_DIR) env.TIDE_DEV_MODES_DIR = EMPTY_DEV_MODES_DIR;
  if (env.FACET_SPRINT_MIN_FREE_MB === undefined) env.FACET_SPRINT_MIN_FREE_MB = "0";
  return sprintMain(argv, {
    ...deps,
    env,
    log: (line) => out.push(line),
    logError: (line) => errs.push(line),
  }).then((code) => ({
    code,
    out: out.length ? JSON.parse(out[out.length - 1]) : null,
    err: errs.length ? JSON.parse(errs[errs.length - 1]) : null,
  }));
}

function fakeGithubCi() {
  return async (sprint) => {
    const sha = integrationHeadSha(sprint);
    const at = new Date().toISOString();
    const entry = appendCiRun(sprint, {
      provider: "github-actions",
      workflow: "ci.yml",
      sha,
      runId: 9001,
      runUrl: "https://github.com/example/repo/actions/runs/9001",
      status: "passed",
      conclusion: "success",
      startedAt: at,
      finishedAt: at,
    });
    return { ok: true, run: entry, error: null };
  };
}

function git(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-repo-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  git(dir, ["config", "user.name", "Test"]);
  fs.mkdirSync(path.join(dir, "product-blueprints"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "hello\n");
  fs.writeFileSync(path.join(dir, "product-blueprints", "alpha.yaml"), `schema: product-blueprint/v1
version: 1
title: Alpha
user_stories:
  - id: us-alpha-one
    title: Alpha one story
    as_a: tester
    i_want: alpha works
    so_that: we know
    status: ready
    acceptance:
      - id: A1
        given: a repo
        when: alpha runs
        then: it passes
  - id: us-alpha-two
    title: Alpha two story
    as_a: tester
    i_want: alpha two works
    so_that: we know
    status: ready
    acceptance:
      - id: A1
        given: a repo
        when: alpha two runs
        then: it passes
`);
  fs.writeFileSync(path.join(dir, "product-blueprints", "beta.yaml"), `schema: product-blueprint/v1
version: 1
title: Beta
user_stories:
  - id: us-beta-one
    title: Beta one story
    as_a: tester
    i_want: beta works
    so_that: we know
    status: ready
    acceptance:
      - id: A1
        given: a repo
        when: beta runs
        then: it passes
`);
  git(dir, ["add", "."]);
  git(dir, ["commit", "-qm", "init"]);
  return dir;
}

test("selectSprintCandidates round-robins across blueprints", () => {
  const c = (id, bp) => ({ id, metadata: { blueprint: bp } });
  const picked = selectSprintCandidates([c("a1", "a"), c("a2", "a"), c("b1", "b"), c("c1", "c")], 3);
  assert.deepEqual(picked.map((x) => x.id), ["a1", "b1", "c1"]);
});

test("parseSprintResult extracts DONE/BLOCKED marker", () => {
  assert.equal(parseSprintResult("did it\nSPRINT_RESULT: DONE").marker, "DONE");
  assert.equal(parseSprintResult("cannot\nSPRINT_RESULT: BLOCKED reason").marker, "BLOCKED");
  assert.equal(parseSprintResult("no marker").marker, null);
});

test("classifySprintFailure categorizes retryable and terminal failures", () => {
  assert.deepEqual(classifySprintFailure("Error: Cannot find package 'foo' code: 'ERR_MODULE_NOT_FOUND'"), { kind: "infra", retryable: true });
  assert.deepEqual(classifySprintFailure("commit failed: fatal: Unable to create index.lock: File exists"), { kind: "infra", retryable: true });
  assert.deepEqual(classifySprintFailure("fatal: worktree is a missing but locked worktree"), { kind: "infra", retryable: true });
  assert.deepEqual(classifySprintFailure("facet: ACP session/new 所选权限模式不可用。"), { kind: "systemic", retryable: true });
  assert.deepEqual(classifySprintFailure("ACP Internal error: MCP servers did not become ready in time"), { kind: "systemic", retryable: true });
  assert.deepEqual(classifySprintFailure("facet: ACP initialize failed: ACP initialize timed out after 30000ms"), { kind: "systemic", retryable: true });
  assert.deepEqual(classifySprintFailure("facet: ACP session/prompt Internal error: Execution could not be confirmed stopped. This session is history-only."), { kind: "systemic", retryable: true });
  assert.deepEqual(classifySprintFailure("socket hang up ECONNRESET"), { kind: "transient", retryable: true });
  assert.deepEqual(classifySprintFailure("facet: ACP agent exited (code 3, signal null)"), { kind: "transient", retryable: true });
  assert.deepEqual(classifySprintFailure("facet: ACP session/prompt Local execution is unavailable. Please try again."), { kind: "transient", retryable: true });
  assert.deepEqual(classifySprintFailure("facet: ACP session/prompt SSE open failed: HTTP 200"), { kind: "transient", retryable: true });
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "facet: ACP session/prompt Local execution is unavailable. Please try again." }), { kind: "transient", retryable: true }, "ACP local-execution blip previously stored as candidate is retried");
  assert.deepEqual(classifySprintFailure("agent gave up without a recognizable runtime problem"), { kind: "candidate", retryable: false });
  assert.deepEqual(classifySprintFailure("facet chat failed"), { kind: "transient", retryable: true }, "silent chat exit is a runtime failure, not a bad task");
  assert.deepEqual(classifySprintFailure("facet chat failed (exit code 1)"), { kind: "transient", retryable: true });
  assert.deepEqual(classifySprintFailure("facet chat failed (signal SIGKILL)"), { kind: "transient", retryable: true });
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "facet chat failed" }), { kind: "transient", retryable: true }, "2027-01-01 storm packets stored as candidate are released for one auto-retry");
  assert.deepEqual(classifySprintFailure("facet: ACP turn stalled (stall; silent 302330ms, last update tool_call_update)"), { kind: "transient", retryable: true }, "ACP turn stall is a runtime failure, not a bad task");
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "facet: ACP turn stalled (stall; silent 311744ms, last update tool_call_update)" }), { kind: "transient", retryable: true }, "2027-01-02 stalled packets stored as candidate are released for one auto-retry");
  assert.deepEqual(classifySprintFailure("facet: ACP session/prompt 查询执行环境状态超时。"), { kind: "transient", retryable: true }, "CLI env-status query timeout is a runtime failure, not a bad task");
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "facet: ACP session/prompt 查询执行环境状态超时。" }), { kind: "transient", retryable: true }, "2027-01-02 pkt-022 stored as candidate is released for one auto-retry");
  assert.deepEqual(classifySprintFailure("agent said: facet chat failed before"), { kind: "candidate", retryable: false }, "the rule only matches the synthetic silent-exit message at the start of the text");
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "ERR_MODULE_NOT_FOUND" }), { kind: "infra", retryable: true }, "stale candidate classification is upgraded when the error text is retryable");
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "facet: ACP initialize failed: ACP initialize timed out after 30000ms" }), { kind: "systemic", retryable: true }, "historical ACP initialize timeout miscandidate is retried");
  assert.deepEqual(failureInfoOfPacket({ failureKind: "candidate", lastError: "agent gave up without a recognizable runtime problem" }), { kind: "candidate", retryable: false }, "genuine candidate failure stays terminal");
  assert.deepEqual(failureInfoOfPacket({ failureKind: "infra", lastError: "agent gave up" }), { kind: "infra", retryable: true }, "stored retryable classification is not downgraded");
  assert.deepEqual(failureInfoOfPacket({ lastError: "spawn failed ENOENT" }), { kind: "infra", retryable: true }, "legacy records are classified from lastError");
});

test("resolveSprintName prefers explicit name, summarizes groups, and falls back to mode + time", () => {
  const groups = ["alpha", "beta", "gamma", "delta"].map((key) => ({ key, title: key, count: 1 }));
  assert.deepEqual(resolveSprintName({ storyGroups: groups }), { name: "alpha、beta 等 4 个分组", source: "auto" });
  assert.deepEqual(resolveSprintName({ name: " 专题批次 ", storyGroups: groups }), { name: "专题批次", source: "explicit" });
  const createdAt = new Date(2026, 11, 28, 8, 20).getTime();
  const fallback = resolveSprintName({ modePlugin: { name: "快捷开发模式" }, createdAt });
  assert.deepEqual(fallback, { name: "快捷开发模式 · 12-28 08:20", source: "auto" });
});

test("facet sprint plan/list/show/status expose explicit and auto sprint names", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-names-"));
  const autoStore = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-names-auto-"));
  try {
    let r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "named-explicit", "--name", " 专题批次 ", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.name, "专题批次");
    assert.equal(r.out.nameSource, "explicit");
    const explicitRec = JSON.parse(fs.readFileSync(path.join(store, "named-explicit.json"), "utf8"));
    assert.equal(explicitRec.name, "专题批次");

    r = await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "named-auto", "--dir", autoStore]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.name, "alpha、beta");
    assert.equal(r.out.nameSource, "auto");

    r = await runCli(["list", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const explicitRow = r.out.sprints.find((s) => s.sprintId === "named-explicit");
    assert.equal(explicitRow.name, "专题批次");
    assert.equal(explicitRow.nameSource, "explicit");

    r = await runCli(["list", "--dir", autoStore]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const autoRow = r.out.sprints.find((s) => s.sprintId === "named-auto");
    assert.equal(autoRow.name, "alpha、beta");
    assert.equal(autoRow.nameSource, "auto");

    r = await runCli(["show", "--id", "named-explicit", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.name, "专题批次");
    assert.equal(r.out.nameSource, "explicit");

    r = await runCli(["status", "--id", "named-auto", "--dir", autoStore]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.name, "alpha、beta");
    assert.equal(r.out.nameSource, "auto");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(autoStore, { recursive: true, force: true });
  }
});

test("runSessionWithQuotaContinue resumes same session with 继续", async () => {
  const prompts = [];
  let calls = 0;
  const out = await runSessionWithQuotaContinue({
    prompt: "do the work",
    config: { max: 2, delayMs: 0 },
    sleep: async () => {},
    turn: async (text, { resume }) => {
      prompts.push({ text, resume });
      calls += 1;
      if (calls === 1) return { ok: true, result: { ok: true, text: "本月额度已用完，请下个月再试", sessionId: "sid-1" } };
      return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE done", sessionId: "sid-1" } };
    },
  });
  assert.equal(out.quotaContinues, 1);
  assert.equal(out.quotaExhausted, false);
  assert.deepEqual(prompts, [
    { text: "do the work", resume: null },
    { text: "继续", resume: "sid-1" },
  ]);
});

test("runSessionWithQuotaContinue recognizes Doubao quota URL and sends 继续", async () => {
  const prompts = [];
  let calls = 0;
  const quotaUrl = "https://www.doubao.com/chat/?message_id=65243979659804674&enter_method=answer_quota_limit&feature_key=doubao_asynchronous_task&trigger_scene=total_quota_limit";
  const out = await runSessionWithQuotaContinue({
    prompt: "do the work",
    config: { max: 2, delayMs: 0 },
    sleep: async () => {},
    turn: async (text, { resume }) => {
      prompts.push({ text, resume });
      calls += 1;
      if (calls === 1) return { ok: true, result: { ok: true, text: quotaUrl, sessionId: "sid-url" } };
      return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE done", sessionId: "sid-url" } };
    },
  });
  assert.equal(out.quotaContinues, 1);
  assert.equal(out.quotaExhausted, false);
  assert.deepEqual(prompts, [
    { text: "do the work", resume: null },
    { text: "继续", resume: "sid-url" },
  ]);
});

test("facet sprint plan -> run (2 parallel mock sessions) -> integrate end-to-end", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-store-"));
  try {
    let r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "cli-sprint", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ok, true);
    assert.equal(r.out.stats.total, 2);
    assert.equal(r.out.packets.length, 2);
    assert.notEqual(r.out.packets[0].blueprint, r.out.packets[1].blueprint, "spread packets across blueprints");

    r = await runCli(["show", "--id", "cli-sprint", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const alpha = r.out.packets.find((p) => p.blueprint === "alpha");
    assert.ok(alpha, JSON.stringify(r.out.packets));
    assert.match(alpha.objective, /作为 tester/);
    assert.equal(alpha.acceptance.length, 1);

    const sessionsSeen = new Set();
    r = await runCli(["run", "--id", "cli-sprint", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      runChatTurn: async ({ packet, prompt, resume }) => {
        assert.match(prompt, /SPRINT_RESULT/);
        if (resume) sessionsSeen.add(resume);
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id, sessionId: "sid-" + packet.id, usage: { inputTokens: 120, outputTokens: 30, totalTokens: 150, costUsd: 0.002 } } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.ran, 2, JSON.stringify(r));
    r = await runCli(["show", "--id", "cli-sprint", "--dir", store]);
    for (const p of r.out.packets) {
      assert.equal(p.usage.totalTokens, 150);
      assert.equal(p.usage.inputTokens, 120);
      assert.equal(p.usage.outputTokens, 30);
      assert.equal(p.usage.costUsd, 0.002);
      assert.equal(p.usage.turns, 1);
      assert.equal(p.usage.usageReported, true);
      assert.ok(p.usage.durationMs >= 0);
    }
    assert.equal(r.out.stats.byStatus.awaiting_integration, 2, JSON.stringify(r.out));

    r = await runCli(["status", "--id", "cli-sprint", "--dir", store]);
    assert.equal(r.out.stats.byStatus.awaiting_integration, 2);
    for (const p of r.out.packets) {
      assert.ok(p.sessionId?.startsWith("sid-pkt-"));
      assert.ok(p.commitSha);
      assert.ok(p.changedFiles >= 1);
      git(repo, ["show-ref", "--verify", "refs/heads/" + p.branch]);
    }

    r = await runCli(["integrate", "--id", "cli-sprint", "--dir", store, "--verify-command", "node -e \"process.exit(0)\""]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integrated, 2, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.integrated, 2, JSON.stringify(r.out));
    const branch = r.out.branch;
    const files = git(repo, ["ls-tree", "-r", "--name-only", branch]).split(/\r?\n/);
    assert.ok(files.includes("pkt-001.txt"));
    assert.ok(files.includes("pkt-002.txt"));

    r = await runCli(["list", "--dir", store]);
    assert.equal(r.out.count, 1);

    // CLI dispatch through the top-level facet entry too
    const top = spawnSync(process.execPath, [CLI, "sprint", "status", "--id", "cli-sprint", "--dir", store], { encoding: "utf8" });
    assert.equal(top.status, 0, top.stderr);
    const parsed = JSON.parse(top.stdout.trim().split(/\r?\n/).pop());
    assert.equal(parsed.stats.byStatus.integrated, 2);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint loop refills slots from a larger queue and auto-integrates each packet", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-loop-store-"));
  try {
    const started = [];
    const finishedAt = {};
    let active = 0;
    let maxActive = 0;
    const r = await runCli(["loop", "--repo", repo, "--limit", "3", "--capacity", "2", "--id", "loop-sprint", "--dir", store, "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      runChatTurn: async ({ packet }) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        started.push({ id: packet.id, at: Date.now() });
        await new Promise((resolve) => setTimeout(resolve, packet.id === "pkt-001" ? 1500 : 10));
        active -= 1;
        finishedAt[packet.id] = Date.now();
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.mode, "loop");
    assert.equal(r.out.ran, 3, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.integrated, 3, JSON.stringify(r.out));
    assert.equal(maxActive, 2, "capacity is respected");
    assert.equal(started.length, 3);
    assert.ok(started[2].at < finishedAt["pkt-001"], "third packet starts on the freed slot before the slow first packet ends");
    const head = git(repo, ["rev-parse", "sprint/loop-sprint/integration"]);
    const files = git(repo, ["ls-tree", "-r", "--name-only", head]).split(/\r?\n/);
    for (const f of ["pkt-001.txt", "pkt-002.txt", "pkt-003.txt"]) assert.ok(files.includes(f), f);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});


test("facet sprint prepares packet worktrees concurrently instead of serializing dispatch", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-worktree-concurrency-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "worktree-concurrency", "--dir", store]);
    let inFlight = 0;
    let maxInFlight = 0;
    let calls = 0;
    const r = await runCli(["run", "--id", "worktree-concurrency", "--dir", store, "--capacity", "3", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "0", FACET_SPRINT_WORKTREE_CONCURRENCY: "3" },
      ensureWorktreeAsync: async ({ repo: targetRepo, baseRef, worktree }) => {
        calls += 1;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 80));
        git(targetRepo, ["worktree", "add", "--detach", worktree, baseRef]);
        inFlight -= 1;
        return { created: true, worktree };
      },
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 3, JSON.stringify(r.out));
    assert.equal(calls, 3, "every packet asks for its own worktree");
    assert.equal(maxInFlight, 3, "three packet worktrees are prepared in parallel");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint retries transient ACP/MCP failures in the same session", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-retry-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "retry-sprint", "--dir", store]);
    let calls = 0;
    const prompts = [];
    const r = await runCli(["run", "--id", "retry-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_TRANSIENT_RETRIES: "2", FACET_SPRINT_RETRY_DELAY_MS: "0" },
      sleep: async () => {},
      runChatTurn: async ({ packet, prompt, resume }) => {
        calls += 1;
        prompts.push({ prompt, resume });
        if (calls === 1) return { ok: false, result: { ok: false, sessionId: "sid-retry", text: "" }, stderr: "facet: ACP Internal error: MCP servers did not become ready in time." };
        fs.writeFileSync(path.join(packet.worktree, "retry.txt"), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nretried", sessionId: "sid-retry" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(calls, 2, JSON.stringify(prompts));
    assert.equal(prompts[0].prompt.includes("SPRINT_RESULT"), true);
    assert.equal(prompts[1].prompt, "继续");
    assert.equal(prompts[1].resume, "sid-retry");
    assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
    assert.equal(r.out.results[0].sessionId, "sid-retry");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint recovers stale running packets by resuming the same session with 继续", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-stale-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "stale-sprint", "--dir", store]);
    const recordPath = path.join(store, "stale-sprint.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    rec.packets[0].status = "running";
    rec.packets[0].sessionId = "sid-stale-session";
    rec.packets[0].worktree = path.join(store, "stale-sprint", "workbenches", "pkt-001");
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let sawContinue = null;
    const r = await runCli(["run", "--id", "stale-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_RETRY_DELAY_MS: "0" },
      sleep: async () => {},
      runChatTurn: async ({ packet, prompt, resume }) => {
        sawContinue = { prompt, resume };
        fs.writeFileSync(path.join(packet.worktree, "resumed.txt"), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nresumed", sessionId: "sid-stale-session" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.resetStale, 1, JSON.stringify(r.out));
    assert.deepEqual(sawContinue, { prompt: "继续", resume: "sid-stale-session" });
    assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
    // The stale reset must go through transitionPacketWorkflow so workflowState
    // and the legacy `status` field never drift apart (they used to: status
    // flipped to interrupted while workflowState stayed running, which made the
    // resume transition a silent no-op).
    const finalRec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(finalRec.packets[0].workflowState, "awaiting_integration");
    assert.ok(
      finalRec.packets[0].stateLog.some((e) => e.from === "running" && e.to === "interrupted" && /previous runner exited mid-session/.test(e.reason)),
      "stale running reset leaves a running->interrupted workflow entry",
    );
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint preserves dirty worktree of a crashed runner and resumes the same session", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-preserve-wip-"));
  const dispatch = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-preserve-dispatch-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "preserve-wip", "--dir", store]);
    const recordPath = path.join(store, "preserve-wip.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const wt = path.join(store, "preserve-wip", "workbenches", "pkt-001");
    git(repo, ["worktree", "add", "--detach", wt, "HEAD"]);
    fs.writeFileSync(path.join(wt, "wip.txt"), "uncommitted work\n");
    const lease = acquireLease({
      dispatchDir: dispatch,
      repoRoot: repo,
      worktree: wt,
      branch: rec.packets[0].branch || null,
      runId: rec.sprintId,
      packetId: rec.packets[0].id,
      ownerPid: 999999,
      env: { ...process.env, TIDE_DISPATCH_DIR: dispatch },
    });
    rec.packets[0].status = "running";
    rec.packets[0].workflowState = "running";
    rec.packets[0].sessionId = "sid-preserved";
    rec.packets[0].worktree = wt;
    rec.packets[0].worktreeLeaseId = lease.leaseId;
    rec.packets[0].leaseStoreDir = dispatch;
    rec.dispatchDir = dispatch;
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let saw = null;
    const env = { ...process.env, TIDE_DISPATCH_DIR: dispatch, FACET_DISPATCH_DIR: dispatch, FACET_SPRINT_RETRY_DELAY_MS: "0" };
    const r = await runCli(["run", "--id", "preserve-wip", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env,
      sleep: async () => {},
      runChatTurn: async ({ packet, prompt, resume }) => {
        const file = path.join(packet.worktree, "wip.txt");
        saw = { prompt, resume, exists: fs.existsSync(file), content: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null };
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\npreserved", sessionId: "sid-preserved" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.resetStale, 1, JSON.stringify(r.out));
    assert.deepEqual(saw, { prompt: "继续", resume: "sid-preserved", exists: true, content: "uncommitted work\n" });
    assert.equal(fs.existsSync(path.join(wt, "wip.txt")), true, "dirty worktree survived runner restart");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(dispatch, { recursive: true, force: true });
  }
});

test("sweepOrphanLeases keeps resumable worktrees when keepWorktrees matches", () => {
  const repo = makeRepo();
  const dispatch = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-keep-dispatch-"));
  const wt = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-keep-wt-"));
  try {
    fs.rmSync(wt, { recursive: true, force: true });
    git(repo, ["worktree", "add", "--detach", wt, "HEAD"]);
    fs.writeFileSync(path.join(wt, "wip.txt"), "keep me\n");
    acquireLease({ dispatchDir: dispatch, repoRoot: repo, worktree: wt, runId: "run-keep", packetId: "pkt-001", ownerPid: 999999 });
    const swept = sweepOrphanLeases({ dispatchDir: dispatch, removeWorktrees: true, keepWorktrees: new Set([wt]) });
    assert.equal(swept.swept.length, 1);
    assert.equal(swept.swept[0].worktreeKept, true);
    assert.equal(swept.swept[0].worktreeRemoved, false);
    assert.equal(fs.existsSync(path.join(wt, "wip.txt")), true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(dispatch, { recursive: true, force: true });
    fs.rmSync(wt, { recursive: true, force: true });
  }
});

test("facet sprint restores a missing worktree from the WIP snapshot before resuming", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-restore-wip-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "restore-wip", "--dir", store]);
    const recordPath = path.join(store, "restore-wip.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const snapWt = path.join(store, "snapshot-wt");
    git(repo, ["worktree", "add", "--detach", snapWt, "HEAD"]);
    fs.writeFileSync(path.join(snapWt, "wip-snapshot.txt"), "saved wip\n");
    git(snapWt, ["add", "."]);
    git(snapWt, ["commit", "-qm", "wip snapshot"]);
    const sha = git(snapWt, ["rev-parse", "HEAD"]);
    git(repo, ["worktree", "remove", "--force", snapWt]);
    const wt = path.join(store, "restore-wip", "workbenches", "pkt-001");
    rec.packets[0].status = "interrupted";
    rec.packets[0].workflowState = "interrupted";
    rec.packets[0].sessionId = "sid-restore";
    rec.packets[0].worktree = wt;
    rec.packets[0].wipSnapshot = { branch: "wip/restore-wip/pkt-001", sha, files: 1, reason: "test", at: Date.now() };
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let saw = null;
    const r = await runCli(["run", "--id", "restore-wip", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_RETRY_DELAY_MS: "0" },
      sleep: async () => {},
      runChatTurn: async ({ packet, prompt, resume }) => {
        const file = path.join(packet.worktree, "wip-snapshot.txt");
        saw = { prompt, resume, exists: fs.existsSync(file), content: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null };
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nrestored", sessionId: "sid-restore" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.deepEqual(saw, { prompt: "继续", resume: "sid-restore", exists: true, content: "saved wip\n" });
    const finalRec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.ok(
      (finalRec.packets[0].recoveryLog ?? []).some((e) => e.action === "restore-worktree-ref" && e.source === "wipSnapshot" && e.sha === sha),
      "recovery log records which snapshot restored the worktree",
    );
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint pauses before creating worktrees when free disk is below threshold", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-disk-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "disk-sprint", "--dir", store]);
    let ran = 0;
    const r = await runCli(["run", "--id", "disk-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp"], {
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "999999999", FACET_SPRINT_DISK_WAIT_MS: "0" },
      runChatTurn: async () => { ran += 1; return { ok: false, stderr: "should not run" }; },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.lowDisk, true, JSON.stringify(r.out));
    assert.equal(ran, 0);
    assert.equal(r.out.stats.byStatus.queued, 1, JSON.stringify(r.out));
    assert.equal(fs.existsSync(path.join(store, "disk-sprint", "workbenches", "pkt-001")), false);
    const rec = JSON.parse(fs.readFileSync(path.join(store, "disk-sprint.json"), "utf8"));
    assert.equal(rec.status, "paused_low_disk");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint waits for disk capacity to recover and keeps dispatching", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-disk-recover-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "disk-recover", "--dir", store]);
    // Pre-create the first packet's worktree so its session starts immediately;
    // the second packet then hits disk pressure while the first runner is live.
    git(repo, ["worktree", "add", "--detach", path.join(store, "disk-recover", "workbenches", "pkt-001"), "HEAD"]);
    const env = { ...process.env, FACET_SPRINT_MIN_FREE_MB: "0", FACET_SPRINT_DISK_WAIT_MS: "60000", FACET_SPRINT_DISK_POLL_MS: "100" };
    let ran = 0;
    let sleeps = 0;
    let releaseFirst;
    const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
    const r = await runCli(["run", "--id", "disk-recover", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env,
      sleep: async () => {
        sleeps += 1;
        // Simulate cleanup freeing enough disk while the worker waits.
        env.FACET_SPRINT_MIN_FREE_MB = "0";
        releaseFirst();
      },
      runChatTurn: async ({ packet }) => {
        ran += 1;
        if (packet.id === "pkt-001") {
          // While the first packet is running, disk pressure blocks the second
          // worktree; the worker must wait instead of draining the loop.
          env.FACET_SPRINT_MIN_FREE_MB = "999999999";
          await firstGate;
        }
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nrecovered", sessionId: "sid-disk-recover" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.lowDisk, false, JSON.stringify(r.out));
    assert.equal(ran, 2);
    assert.ok(sleeps >= 1, "worker waited for disk recovery");
    assert.equal(r.out.stats.byStatus.awaiting_integration, 2, JSON.stringify(r.out));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint reclaims stale terminal worktrees before waiting for disk", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-disk-reclaim-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "disk-reclaim", "--dir", store]);
    const recordPath = path.join(store, "disk-reclaim.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const staleWt = path.join(store, "disk-reclaim", "workbenches", "pkt-001");
    git(repo, ["worktree", "add", "--detach", staleWt, "HEAD"]);
    fs.writeFileSync(path.join(staleWt, "stale.txt"), "stale\n");
    rec.packets[0].status = "integrated";
    rec.packets[0].worktree = staleWt;
    rec.packets[0].branch = "sprint/disk-reclaim/pkt-001";
    rec.packets[0].commitSha = git(repo, ["rev-parse", "HEAD"]);
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let ran = 0;
    const r = await runCli(["run", "--id", "disk-reclaim", "--dir", store, "--capacity", "1", "--harness", "doubao-acp"], {
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "999999999", FACET_SPRINT_DISK_WAIT_MS: "0" },
      runChatTurn: async () => { ran += 1; return { ok: false, stderr: "should not run" }; },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(ran, 0);
    assert.equal(fs.existsSync(staleWt), false, "stale terminal worktree removed before dispatch");
    const after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.ok(after.packets[0].worktreeRemovedAt, "worktreeRemovedAt recorded");
    assert.equal(git(repo, ["worktree", "list"]).includes(staleWt), false, "stale git worktree registration pruned");
    assert.equal(after.status, "paused_low_disk");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("a packet's changedFiles are diffed from the tree it branched off, not the stale sprint base", () => {
  // 2027-01-02：sprint.baseSha 建 sprint 时固定，几小时后已落后 152 个 commit；每个包的
  // worktree 却是从当时的 integration/repo HEAD 建的。用 sprint.baseSha 做基准 ⇒ 每个包都
  // 显示改了 7048 个文件 ⇒ 派生 architecture_changed ⇒ 逼所有包写架构文档、全部卡门。
  const repo = makeRepo();
  try {
    const sprintBase = git(repo, ["rev-parse", "HEAD"]);
    // 建 sprint 之后别人合入的历史（这些改动不属于任何包）
    for (const name of ["merged-a.txt", "merged-b.txt"]) {
      fs.writeFileSync(path.join(repo, name), name + "\n");
      git(repo, ["add", name]);
      git(repo, ["commit", "-q", "-m", "unrelated " + name]);
    }
    const worktreeBase = git(repo, ["rev-parse", "HEAD"]);
    const wt = path.join(repo, "..", path.basename(repo) + "-pkt-001");
    git(repo, ["worktree", "add", "--detach", wt, worktreeBase]);
    fs.writeFileSync(path.join(wt, "packet-only.txt"), "packet\n");
    git(wt, ["add", "packet-only.txt"]);
    git(wt, ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-q", "-m", "packet work"]);

    const sprint = { sprintId: "diff-base", repoRoot: repo, baseSha: sprintBase };
    const packet = { id: "pkt-001", branch: "sprint/diff-base/pkt-001", worktree: wt };

    // 没有记录 packet.baseSha 时（恢复/老记录），基准取 worktree 分支的 merge-base。
    assert.equal(packetDiffBase(wt, sprint, packet), worktreeBase);
    const commit = commitPacketWorktree({ sprint, packet });
    assert.equal(commit.ok, true);
    assert.deepEqual(commit.changedFiles, ["packet-only.txt"]);

    // 记录过 packet.baseSha 时以它为准，不再走 merge-base。
    const explicit = { ...packet, baseSha: sprintBase };
    assert.equal(packetDiffBase(wt, sprint, explicit), sprintBase);
    fs.rmSync(wt, { recursive: true, force: true });
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("facet sprint dispatches before slow background worktree cleanup finishes", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-cleanup-bg-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "cleanup-bg", "--dir", store]);
    const recordPath = path.join(store, "cleanup-bg.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const staleWt = path.join(store, "cleanup-bg", "workbenches", "pkt-002");
    git(repo, ["worktree", "add", "--detach", staleWt, "HEAD"]);
    fs.writeFileSync(path.join(staleWt, "stale.txt"), "stale\n");
    rec.packets[1].status = "integrated";
    rec.packets[1].worktree = staleWt;
    rec.packets[1].branch = "sprint/cleanup-bg/pkt-002";
    rec.packets[1].commitSha = git(repo, ["rev-parse", "HEAD"]);
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let releaseCleanup;
    const cleanupGate = new Promise((resolve) => { releaseCleanup = resolve; });
    let cleanupCalls = 0;
    let dispatched = false;
    const runPromise = runCli(["run", "--id", "cleanup-bg", "--dir", store, "--capacity", "1", "--harness", "doubao-acp"], {
      // The cleanup gate is held for 30s, so "dispatch did not wait" stays provable even on a
      // loaded host; the wait budget below only has to beat the CLI's own startup cost.
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "0", FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS: "30000" },
      removeWorktree: async (wt) => {
        cleanupCalls += 1;
        await cleanupGate;
        try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* ignore */ }
        return { ok: true };
      },
      runChatTurn: async ({ packet }) => {
        dispatched = true;
        releaseCleanup();
        fs.writeFileSync(path.join(packet.worktree, "ok.txt"), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nok", sessionId: "sid-cleanup-bg" } };
      },
    });
    let timer;
    const outcome = await Promise.race([
      runPromise.then((result) => ({ kind: "done", result })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ kind: "blocked" }), 8000); }),
    ]);
    clearTimeout(timer);
    if (outcome.kind === "blocked") releaseCleanup();
    const r = outcome.kind === "done" ? outcome.result : await runPromise;
    assert.equal(outcome.kind, "done", "dispatch must not wait for slow background cleanup");
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(dispatched, true);
    assert.ok(cleanupCalls >= 1, "background cleanup was started");
    assert.equal(r.out.stats.byStatus.awaiting_integration, 1, JSON.stringify(r.out));
    assert.ok(r.out.cleanup, "cleanup stats exposed in result");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint reclaims terminal worktrees concurrently", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-cleanup-concurrency-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "cleanup-concurrency", "--dir", store]);
    const recordPath = path.join(store, "cleanup-concurrency.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    for (const idx of [0, 1]) {
      const packet = rec.packets[idx];
      const staleWt = path.join(store, "cleanup-concurrency", "workbenches", packet.id);
      git(repo, ["worktree", "add", "--detach", staleWt, "HEAD"]);
      fs.writeFileSync(path.join(staleWt, "stale.txt"), "stale\n");
      packet.status = "integrated";
      packet.worktree = staleWt;
      packet.branch = `sprint/cleanup-concurrency/${packet.id}`;
      packet.commitSha = git(repo, ["rev-parse", "HEAD"]);
    }
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let activeCleanups = 0;
    let maxActiveCleanups = 0;
    let cleanupCalls = 0;
    const r = await runCli(["run", "--id", "cleanup-concurrency", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate"], {
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "0", FACET_SPRINT_WORKTREE_CLEANUP_CONCURRENCY: "2", FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS: "5000" },
      removeWorktree: async (wt) => {
        cleanupCalls += 1;
        activeCleanups += 1;
        maxActiveCleanups = Math.max(maxActiveCleanups, activeCleanups);
        await new Promise((resolve) => setTimeout(resolve, 100));
        activeCleanups -= 1;
        try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* ignore */ }
        return { ok: true };
      },
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, "ok.txt"), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nok", sessionId: "sid-cleanup-concurrency" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.ok(cleanupCalls >= 2, "both stale worktrees requested cleanup");
    assert.equal(maxActiveCleanups, 2, "terminal worktree cleanup runs in parallel");
    assert.ok(r.out.cleanup.completed >= 2, JSON.stringify(r.out.cleanup));
    const after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.ok(after.packets[0].worktreeRemovedAt);
    assert.ok(after.packets[1].worktreeRemovedAt);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint combines low-disk recovery, concurrent cleanup, and auto-integration", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-disk-auto-clean-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "disk-auto-clean", "--dir", store]);
    const recordPath = path.join(store, "disk-auto-clean.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    for (const idx of [0, 1]) {
      const packet = rec.packets[idx];
      const staleWt = path.join(store, "disk-auto-clean", "workbenches", packet.id);
      git(repo, ["worktree", "add", "--detach", staleWt, "HEAD"]);
      fs.writeFileSync(path.join(staleWt, "stale.txt"), "stale\n");
      packet.status = "integrated";
      packet.worktree = staleWt;
      packet.branch = `sprint/disk-auto-clean/${packet.id}`;
      packet.commitSha = git(repo, ["rev-parse", "HEAD"]);
    }
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    const env = { ...process.env, FACET_SPRINT_MIN_FREE_MB: "999999999", FACET_SPRINT_DISK_WAIT_MS: "60000", FACET_SPRINT_DISK_POLL_MS: "50", FACET_SPRINT_WORKTREE_CLEANUP_CONCURRENCY: "2", FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS: "5000" };
    let activeCleanups = 0;
    let maxActiveCleanups = 0;
    let cleanupCalls = 0;
    let duringCleanup = null;
    const r = await runCli(["run", "--id", "disk-auto-clean", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate"], {
      env,
      removeWorktree: async (wt) => {
        cleanupCalls += 1;
        activeCleanups += 1;
        maxActiveCleanups = Math.max(maxActiveCleanups, activeCleanups);
        if (!duringCleanup) {
          try { duringCleanup = JSON.parse(fs.readFileSync(recordPath, "utf8")).cleanup; } catch { /* ignore */ }
        }
        await new Promise((resolve) => setTimeout(resolve, 120));
        activeCleanups -= 1;
        try { fs.rmSync(wt, { recursive: true, force: true }); } catch { /* ignore */ }
        env.FACET_SPRINT_MIN_FREE_MB = "0";
        return { ok: true };
      },
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, "ok.txt"), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nok", sessionId: "sid-disk-auto-clean" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.lowDisk, false, JSON.stringify(r.out));
    assert.ok(cleanupCalls >= 2, "both terminal worktrees cleaned before dispatch");
    assert.equal(maxActiveCleanups, 2, "cleanup concurrency applied during low-disk recovery");
    assert.ok(duringCleanup && duringCleanup.pending >= 2 && duringCleanup.scheduled >= 2, `cleanup stats persisted while running: ${JSON.stringify(duringCleanup)}`);
    assert.ok(r.out.cleanup.completed >= 2, JSON.stringify(r.out.cleanup));
    const after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.ok(after.cleanup && after.cleanup.completed >= 2 && after.cleanup.pending === 0, JSON.stringify(after.cleanup));
    assert.equal(after.packets[2].status, "integrated", JSON.stringify(after.packets[2]));
    assert.equal(fs.existsSync(after.packets[0].worktree), false);
    assert.equal(fs.existsSync(after.packets[1].worktree), false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint cleanup --all-sprints sweeps old terminal worktrees and protects active sprint", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-cleanup-history-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "old-sprint", "--dir", store]);
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "active-sprint", "--dir", store, "--include-planned"]);
    const oldPath = path.join(store, "old-sprint.json");
    const activePath = path.join(store, "active-sprint.json");
    const oldRec = JSON.parse(fs.readFileSync(oldPath, "utf8"));
    const activeRec = JSON.parse(fs.readFileSync(activePath, "utf8"));
    const oldWt = path.join(store, "old-sprint", "workbenches", "pkt-001");
    const activeWt = path.join(store, "active-sprint", "workbenches", "pkt-001");
    git(repo, ["worktree", "add", "--detach", oldWt, "HEAD"]);
    git(repo, ["worktree", "add", "--detach", activeWt, "HEAD"]);
    fs.writeFileSync(path.join(oldWt, "stale.txt"), "stale\n");
    fs.writeFileSync(path.join(activeWt, "live.txt"), "live\n");
    oldRec.packets[0].status = "integrated";
    oldRec.packets[0].worktree = oldWt;
    oldRec.packets[0].branch = "sprint/old-sprint/pkt-001";
    oldRec.packets[0].commitSha = git(repo, ["rev-parse", "HEAD"]);
    activeRec.packets[0].status = "running";
    activeRec.packets[0].worktree = activeWt;
    activeRec.packets[0].branch = "sprint/active-sprint/pkt-001";
    activeRec.status = "running";
    fs.writeFileSync(oldPath, JSON.stringify(oldRec, null, 2) + "\n");
    fs.writeFileSync(activePath, JSON.stringify(activeRec, null, 2) + "\n");
    const oldOrphan = path.join(store, "old-sprint", "workbenches", "orphan-old");
    fs.mkdirSync(oldOrphan, { recursive: true });
    fs.writeFileSync(path.join(oldOrphan, "junk.txt"), "junk\n");
    const r = await runCli(["cleanup", "--all-sprints", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.allSprints, true, JSON.stringify(r.out));
    assert.ok(r.out.skipped >= 1, JSON.stringify(r.out));
    assert.ok(r.out.removed >= 2, JSON.stringify(r.out));
    assert.equal(fs.existsSync(oldWt), false, "old integrated worktree removed");
    assert.equal(fs.existsSync(oldOrphan), false, "old orphan worktree directory removed");
    assert.equal(fs.existsSync(activeWt), true, "active sprint worktree protected");
    assert.equal(JSON.parse(fs.readFileSync(oldPath, "utf8")).packets[0].worktreeRemovedAt > 0, true);
    const activeAfter = JSON.parse(fs.readFileSync(activePath, "utf8"));
    assert.equal(activeAfter.packets[0].status, "running");
    assert.equal(activeAfter.packets[0].worktreeRemovedAt, undefined);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint bounds a hanging worktree cleanup and records the timeout", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-cleanup-timeout-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "cleanup-timeout", "--dir", store]);
    const recordPath = path.join(store, "cleanup-timeout.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const staleWt = path.join(store, "cleanup-timeout", "workbenches", "pkt-002");
    git(repo, ["worktree", "add", "--detach", staleWt, "HEAD"]);
    fs.writeFileSync(path.join(staleWt, "stale.txt"), "stale\n");
    rec.packets[1].status = "integrated";
    rec.packets[1].worktree = staleWt;
    rec.packets[1].branch = "sprint/cleanup-timeout/pkt-002";
    rec.packets[1].commitSha = git(repo, ["rev-parse", "HEAD"]);
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
    let cleanupCalls = 0;
    const started = Date.now();
    const r = await runCli(["run", "--id", "cleanup-timeout", "--dir", store, "--capacity", "1", "--harness", "doubao-acp"], {
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "999999999", FACET_SPRINT_WORKTREE_CLEANUP_TIMEOUT_MS: "100", FACET_SPRINT_DISK_WAIT_MS: "0" },
      removeWorktree: () => {
        cleanupCalls += 1;
        return new Promise(() => {});
      },
      runChatTurn: async () => { throw new Error("should not dispatch while disk stays low"); },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.ok(Date.now() - started < 2000, "hanging cleanup must be bounded");
    assert.equal(r.out.lowDisk, true, JSON.stringify(r.out));
    assert.ok(cleanupCalls >= 1, "cleanup attempted");
    assert.ok(r.out.cleanup.timedOut >= 1, JSON.stringify(r.out.cleanup));
    const after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.ok(after.packets[1].worktreeCleanupTimedOutAt, "timeout recorded on packet");
    assert.equal(fs.existsSync(staleWt), true, "timed-out worktree left for a later reclaim pass");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint auto-integrates without auto-land and releases explicitly to gitee main", async () => {
  const repo = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-remote-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-land-"));
  try {
    git(remote, ["init", "--bare", "-q"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(repo, ["remote", "add", "gitee", remote]);
    git(repo, ["push", "-q", "gitee", "HEAD:refs/heads/main"]);
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "land-sprint", "--dir", store]);
    const r = await runCli(["run", "--id", "land-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate", "--auto-land", "--land-remote", "gitee", "--verify-command", "true", "--timeout-ms", "5000"], {
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, "landed.txt"), "landed\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nlanded", sessionId: "sid-land" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.integrated, 1, JSON.stringify(r.out));
    assert.equal(r.out.autoLand, false, "run never auto-lands");
    assert.equal(r.out.autoLandRequested, true, "legacy flag is reported as ignored request");
    assert.equal(r.out.integration?.landedSha ?? null, null, "integrated batch is not landed before CI + approval");
    const beforeLandFiles = git(remote, ["ls-tree", "-r", "--name-only", "main"]).split(/\r?\n/);
    assert.ok(!beforeLandFiles.includes("landed.txt"), "remote main must stay unchanged before explicit release");
    const recBefore = JSON.parse(fs.readFileSync(path.join(store, "land-sprint.json"), "utf8"));
    const packet = recBefore.packets[0];
    assert.equal(packet.status, "integrated");
    assert.equal(packet.landedAt ?? null, null);
    assert.equal(packet.workflowState, "integrated");
    assert.equal(fs.existsSync(packet.worktree), false, "integrated packet worktree is reclaimed");
    assert.ok(packet.worktreeRemovedAt, "worktreeRemovedAt recorded");
    assert.ok(git(repo, ["show-ref", "--verify", "--hash", "refs/heads/" + packet.branch]));

    // Explicit batch CI bound to the integration SHA, then explicit release approval.
    const ci = await runCli(["ci", "--id", "land-sprint", "--dir", store, "--provider", "github-actions", "--workflow", "ci.yml"], { runGithubActionsCi: fakeGithubCi() });
    assert.equal(ci.code, 0, JSON.stringify(ci));
    assert.equal(ci.out.ciRun.status, "passed", JSON.stringify(ci.out));
    assert.equal(ci.out.ciRun.sha, r.out.integration.headSha);
    assert.equal(ci.out.ciRun.provider, "github-actions");
    const blockedRelease = await runCli(["release", "--id", "land-sprint", "--dir", store, "--approve", "--by", "tester", "--land", "--remote", "gitee"]);
    assert.equal(blockedRelease.code, 0, JSON.stringify(blockedRelease));
    assert.equal(blockedRelease.out.released, true, JSON.stringify(blockedRelease.out));
    assert.ok(blockedRelease.out.landed?.head, JSON.stringify(blockedRelease.out));
    const remoteFiles = git(remote, ["ls-tree", "-r", "--name-only", "main"]).split(/\r?\n/);
    assert.ok(remoteFiles.includes("landed.txt"), remoteFiles.join(","));
    const rec = JSON.parse(fs.readFileSync(path.join(store, "land-sprint.json"), "utf8"));
    assert.ok(rec.integration.landedSha, "release records landedSha");
    assert.ok(rec.packets[0].landedAt, "released packet records landedAt");
    assert.equal(rec.packets[0].workflowState, "landed");
    assert.equal(rec.releases.length, 1);
    assert.equal(rec.releases[0].approvedBy, "tester");
    assert.equal(rec.releases[0].ciRunId, ci.out.ciRun.id);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint loop auto-integrates queued packets but never auto-lands", async () => {
  const repo = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-remote-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-auto-land-dispatch-"));
  try {
    git(remote, ["init", "--bare", "-q"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(repo, ["remote", "add", "gitee", remote]);
    git(repo, ["push", "-q", "gitee", "HEAD:refs/heads/main"]);
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "1", "--id", "auto-land-dispatch", "--dir", store]);
    let chatCalls = 0;
    let landCalls = 0;
    const r = await runCli(["run", "--id", "auto-land-dispatch", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate", "--auto-land", "--land-remote", "gitee", "--verify-command", "true", "--timeout-ms", "5000"], {
      sleep: async () => {},
      landIntegration: async () => { landCalls += 1; throw new Error("auto-land must not be called"); },
      runChatTurn: async ({ packet }) => {
        chatCalls += 1;
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nok", sessionId: `sid-${packet.id}` } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(chatCalls, 2);
    assert.equal(landCalls, 0, "run loop must never auto-land");
    assert.equal(r.out.autoLand, false);
    assert.ok(r.out.autoLandNote, "ignored auto-land request is explained");
    const rec = JSON.parse(fs.readFileSync(path.join(store, "auto-land-dispatch.json"), "utf8"));
    assert.equal(rec.packets.filter((p) => p.status === "integrated").length, 2, JSON.stringify(rec.stats));
    assert.ok(rec.packets.every((p) => !p.landedAt), "packets remain unlanded until explicit CI + release");
    const remoteFiles = git(remote, ["ls-tree", "-r", "--name-only", "main"]).split(/\r?\n/);
    assert.ok(!remoteFiles.includes("pkt-001.txt") && !remoteFiles.includes("pkt-002.txt"), "remote main untouched by run loop");
    assert.ok(rec.integration?.headSha, "integration headSha recorded for later CI binding");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint land fetches latest remote main even when a stale local gitee/main branch exists", async () => {
  const repo = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-remote-"));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-other-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-land2-"));
  try {
    git(remote, ["init", "--bare", "-q"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(repo, ["remote", "add", "gitee", remote]);
    git(repo, ["push", "-q", "gitee", "HEAD:refs/heads/main"]);
    // A stale local branch named like the remote tracking ref used to shadow
    // refs/remotes/gitee/main and make land skip merging the real remote main.
    git(repo, ["branch", "gitee/main"]);
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "land-race", "--dir", store]);
    const r = await runCli(["run", "--id", "land-race", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate", "--verify-command", "true", "--timeout-ms", "5000"], {
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, "packet.txt"), "packet\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\npacket", sessionId: "sid-race" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const ci = await runCli(["ci", "--id", "land-race", "--dir", store, "--provider", "github-actions", "--workflow", "ci.yml"], { runGithubActionsCi: fakeGithubCi() });
    assert.equal(ci.code, 0, JSON.stringify(ci));
    const approve = await runCli(["release", "--id", "land-race", "--dir", store, "--approve", "--by", "reviewer", "--note", "ci passed"]);
    assert.equal(approve.code, 0, JSON.stringify(approve));
    assert.equal(approve.out.released, false);
    // Another agent advances remote main after CI/approval, before land.
    const clone = spawnSync("git", ["clone", "-q", remote, other], { encoding: "utf8" });
    assert.equal(clone.status, 0, clone.stderr);
    git(other, ["config", "user.email", "other@example.com"]);
    git(other, ["config", "user.name", "Other"]);
    fs.writeFileSync(path.join(other, "remote-advance.txt"), "advance\n");
    git(other, ["add", "remote-advance.txt"]);
    git(other, ["commit", "-qm", "remote advance"]);
    git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
    const land = await runCli(["land", "--id", "land-race", "--dir", store, "--remote", "gitee"]);
    assert.equal(land.code, 0, JSON.stringify(land));
    assert.ok(land.out.head, JSON.stringify(land));
    const files = git(remote, ["ls-tree", "-r", "--name-only", "main"]).split(/\r?\n/);
    assert.ok(files.includes("packet.txt"), files.join(","));
    assert.ok(files.includes("remote-advance.txt"), files.join(","));
    const rec = JSON.parse(fs.readFileSync(path.join(store, "land-race.json"), "utf8"));
    assert.equal(rec.integration.lastLandError ?? null, null);
    assert.ok(rec.integration.landedSha);
    assert.equal(fs.existsSync(path.join(rec.worktreeRoot, "workbenches", "landing")), false, "landing worktree cleaned up");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint retries a merge conflict once from the latest integration head", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-conflict-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "conflict-retry", "--dir", store]);
    const r = await runCli(["run", "--id", "conflict-retry", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--auto-integrate", "--timeout-ms", "5000"], {
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        const file = path.join(packet.worktree, "shared.txt");
        if (!packet.conflictRetries) fs.writeFileSync(file, `${packet.id}\n`);
        else fs.appendFileSync(file, `${packet.id}-retry\n`);
        return { ok: true, result: { ok: true, text: `SPRINT_RESULT: DONE\n${packet.id}`, sessionId: `sid-${packet.id}-${packet.conflictRetries ?? 0}` } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.integrated, 2, JSON.stringify(r.out));
    assert.equal(r.out.stats.byStatus.merge_conflict ?? 0, 0);
    const rec = JSON.parse(fs.readFileSync(path.join(store, "conflict-retry.json"), "utf8"));
    assert.ok(rec.packets.some((p) => p.conflictRetries === 1), JSON.stringify(rec.packets.map((p) => [p.id, p.status, p.conflictRetries])));
    assert.ok(rec.packets.every((p) => p.conflictRetries !== 1 || (p.conflictHistory?.length ?? 0) === 1));
    const merged = git(repo, ["show", "sprint/conflict-retry/integration:shared.txt"]);
    assert.match(merged, /-retry/);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint circuit-breaks systemic ACP invalid argument errors without burning queued packets", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-systemic-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "1", "--id", "systemic-sprint", "--dir", store]);
    let calls = 0;
    const r = await runCli(["run", "--id", "systemic-sprint", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: {
        ...process.env,
        FACET_SPRINT_RETRY_DELAY_MS: "0",
        FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD: "2",
        FACET_SPRINT_SYSTEMIC_FAILURE_WINDOW_MS: "60000",
        FACET_DOUBAO_STORAGE_PRUNE: "0",
      },
      sleep: async () => {},
      runChatTurn: async () => {
        calls += 1;
        return { ok: false, result: { ok: false, sessionId: null, text: "" }, stderr: 'facet: ACP "invalid argument"' };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(calls, 2, "circuit opens after threshold failures with capacity 1");
    assert.ok(r.out.systemicPause, JSON.stringify(r.out));
    assert.equal(r.out.stats.total, 3);
    assert.equal(r.out.stats.byStatus.queued, 3, JSON.stringify(r.out.stats));
    assert.equal(r.out.stats.byStatus.failed ?? 0, 0, "systemic failures are requeued, not failed");
    const rec = JSON.parse(fs.readFileSync(path.join(store, "systemic-sprint.json"), "utf8"));
    assert.equal(rec.status, "paused_systemic_acp");
    assert.ok(rec.packets.every((p) => p.status === "queued"));
    assert.ok(rec.packets.every((p) => p.lastError === null || /systemic_acp_failure/.test(p.lastError)));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint: doubao 共享服务起不来走 harness 画像（harness_unavailable），不包内重试、停顿用 harness 冷却", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-harness-unavailable-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "1", "--id", "harness-down", "--dir", store]);
    let calls = 0;
    const r = await runCli(["run", "--id", "harness-down", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: {
        ...process.env,
        FACET_SPRINT_TRANSIENT_RETRIES: "3",
        FACET_SPRINT_RETRY_DELAY_MS: "0",
        FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD: "1",
        FACET_SPRINT_SYSTEMIC_FAILURE_WINDOW_MS: "60000",
        FACET_DOUBAO_STORAGE_PRUNE: "0",
      },
      sleep: async () => {},
      runChatTurn: async () => {
        calls += 1;
        return { ok: false, result: { ok: false, sessionId: null, text: "" }, stderr: "facet: ACP initialize failed: ACP agent exited (code 3, signal null)" };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(calls, 1, "harness_unavailable 不做包内 3 次原地重试，一次就交回 requeue");
    assert.ok(r.out.systemicPause, JSON.stringify(r.out));
    assert.equal(r.out.systemicPause.reason, "harness_unavailable");
    assert.equal(r.out.systemicPause.harness, "doubao");
    assert.equal(r.out.systemicPause.ruleId, "doubao-runtime-unavailable");
    assert.equal(r.out.systemicPause.cooldownMs, 600000);
    assert.equal(r.out.stats.total, 2);
    assert.equal(r.out.stats.byStatus.queued, 2, JSON.stringify(r.out.stats));
    assert.equal(r.out.stats.byStatus.failed ?? 0, 0, "harness_unavailable 只 requeue，不烧成 failed");
    const rec = JSON.parse(fs.readFileSync(path.join(store, "harness-down.json"), "utf8"));
    assert.equal(rec.status, "paused_systemic_acp");
    assert.ok(rec.packets.every((p) => p.status === "queued"));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});


test("facet sprint auto-retries classified retryable failures with a bound", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-failure-retry-"));
  try {
    const env = { ...process.env, FACET_SPRINT_MIN_FREE_MB: "0", FACET_SPRINT_FAILED_REPLAN_RETRIES: "1" };
    let r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "first", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 2);
    const firstIds = r.out.packets.map((p) => p.candidateId);
    const firstRecordPath = path.join(store, "first.json");
    const firstRecord = JSON.parse(fs.readFileSync(firstRecordPath, "utf8"));
    firstRecord.packets[0].status = "failed";
    firstRecord.packets[0].lastError = "Error: Cannot find package 'foo' code: 'ERR_MODULE_NOT_FOUND'";
    firstRecord.packets[1].status = "failed";
    firstRecord.packets[1].lastError = "agent gave up without a recognizable runtime problem";
    fs.writeFileSync(firstRecordPath, JSON.stringify(firstRecord, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "second", "--dir", store], { env });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 2, "retryable failed candidate and uncovered story are planned; candidate failure stays skipped");
    const retried = r.out.packets.find((p) => p.candidateId === firstIds[0]);
    assert.ok(retried, "retryable failed candidate is replanned");
    assert.equal(retried.prior?.failedRetry, true);
    assert.equal(retried.prior?.failureKind, "infra");
    assert.equal(r.out.packets.some((p) => p.candidateId === firstIds[1]), false, "candidate failure is not auto-retried");

    const secondRecordPath = path.join(store, "second.json");
    const secondRecord = JSON.parse(fs.readFileSync(secondRecordPath, "utf8"));
    const again = secondRecord.packets.find((p) => p.candidateId === firstIds[0]);
    again.status = "failed";
    again.lastError = "commit failed: fatal: Unable to create index.lock: File exists";
    fs.writeFileSync(secondRecordPath, JSON.stringify(secondRecord, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "2", "--id", "third", "--dir", store], { env });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 0, "retry bound stops automatic replanning after the configured retries");

    r = await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "2", "--id", "forced", "--dir", store, "--retry-failed"], { env });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 2, "--retry-failed still explicitly releases failed candidates past the automatic bound");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint auto-retries historical candidate records whose lastError is now recognized as systemic", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-miscandidate-retry-"));
  try {
    let r = await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "first", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const firstId = r.out.packets[0].candidateId;
    const firstRecordPath = path.join(store, "first.json");
    const firstRecord = JSON.parse(fs.readFileSync(firstRecordPath, "utf8"));
    firstRecord.packets[0].status = "failed";
    firstRecord.packets[0].failureKind = "candidate";
    firstRecord.packets[0].lastError = "facet: ACP initialize failed: ACP initialize timed out after 30000ms";
    fs.writeFileSync(firstRecordPath, JSON.stringify(firstRecord, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "second", "--dir", store], {
      env: { ...process.env, FACET_SPRINT_MIN_FREE_MB: "0", FACET_SPRINT_FAILED_REPLAN_RETRIES: "2" },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const retried = r.out.packets.find((p) => p.candidateId === firstId);
    assert.ok(retried, "stale candidate ACP initialize timeout is auto-replanned instead of permanently skipped");
    assert.equal(retried.prior?.failedRetry, true);
    assert.equal(retried.prior?.failureKind, "systemic");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint records failureKind when a packet fails", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-failure-kind-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "fail-kind", "--dir", store]);
    const r = await runCli(["run", "--id", "fail-kind", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_RETRY_DELAY_MS: "0" },
      sleep: async () => {},
      runChatTurn: async () => ({
        ok: false,
        result: { ok: false, sessionId: null, text: "" },
        stderr: "facet: turn produced no usable result",
      }),
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const rec = JSON.parse(fs.readFileSync(path.join(store, "fail-kind.json"), "utf8"));
    assert.equal(rec.packets[0].status, "failed");
    assert.equal(rec.packets[0].failureKind, "candidate");
    assert.equal(rec.packets[0].failureRetryable, false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint snapshots uncommitted packet work to a wip branch when a turn stops", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-wip-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "wip-snap", "--dir", store]);
    let calls = 0;
    const r = await runCli(["run", "--id", "wip-snap", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_RETRY_DELAY_MS: "0" },
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        calls += 1;
        fs.writeFileSync(path.join(packet.worktree, "half-done.txt"), `wip attempt ${calls}\n`);
        return { ok: false, result: { ok: false, sessionId: null, text: "" }, stderr: "facet: ACP session/prompt SSE open failed: HTTP 200" };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const rec = JSON.parse(fs.readFileSync(path.join(store, "wip-snap.json"), "utf8"));
    const pkt = rec.packets[0];
    assert.equal(pkt.status, "failed");
    assert.ok(pkt.wipSnapshot && pkt.wipSnapshot.sha, JSON.stringify(pkt.wipSnapshot));
    assert.equal(pkt.wipSnapshot.branch, "wip/wip-snap/pkt-001");
    assert.ok(pkt.wipSnapshot.files >= 1, JSON.stringify(pkt.wipSnapshot));
    // The wip branch survives worktree removal: the file written by the failed
    // turn is retrievable straight from the repo.
    const names = git(repo, ["show", "--name-only", "--format=", pkt.wipSnapshot.sha]);
    assert.ok(names.includes("half-done.txt"), names);
    const branchSha = git(repo, ["rev-parse", pkt.wipSnapshot.branch]).trim();
    assert.equal(branchSha, pkt.wipSnapshot.sha);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint plan dedupes across records, replans interrupted, and skips empty loops", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-dedupe-"));
  try {
    let r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "first", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 2);
    const firstIds = r.out.packets.map((p) => p.candidateId);
    const firstRecordPath = path.join(store, "first.json");
    const firstRecord = JSON.parse(fs.readFileSync(firstRecordPath, "utf8"));
    firstRecord.packets[0].status = "interrupted";
    fs.writeFileSync(firstRecordPath, JSON.stringify(firstRecord, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "second", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 1, "interrupted candidate is replanned, queued candidate is skipped");
    assert.equal(r.out.packets[0].candidateId, firstIds[0]);

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "third", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 1, "only the last uncovered story remains");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "fourth", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 0, "all gaps already covered by prior records");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "forced", "--dir", store, "--include-planned"]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 2, "--include-planned bypasses dedupe");

    r = await runCli(["loop", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "empty-loop", "--dir", store, "--harness", "doubao-acp"]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.skipped, true);
    assert.equal(r.out.reason, "no gaps");
    assert.equal(fs.existsSync(path.join(store, "empty-loop.json")), false, "empty loop record is not persisted");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint --retry-failed releases only historical failed candidates", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-retry-failed-"));
  try {
    let r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "first", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 2);
    const firstIds = r.out.packets.map((p) => p.candidateId);
    const firstRecordPath = path.join(store, "first.json");
    const firstRecord = JSON.parse(fs.readFileSync(firstRecordPath, "utf8"));
    firstRecord.packets[0].status = "failed";
    firstRecord.packets[1].status = "blocked";
    fs.writeFileSync(firstRecordPath, JSON.stringify(firstRecord, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "default-skip", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 1, "failed and blocked stay skipped; only the uncovered third story remains");
    assert.ok(!firstIds.includes(r.out.packets[0].candidateId));

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "retry-failed", "--dir", store, "--retry-failed"]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 1, "--retry-failed only releases historical failed candidates");
    assert.equal(r.out.packets[0].candidateId, firstIds[0]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint replans unlanded integrated candidates after a land failure", async () => {
  const repo = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-remote-"));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-other-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-land-fail-"));
  try {
    git(remote, ["init", "--bare", "-q"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(repo, ["remote", "add", "gitee", remote]);
    git(repo, ["push", "-q", "gitee", "HEAD:refs/heads/main"]);
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "land-failed", "--dir", store]);
    const clone = spawnSync("git", ["clone", "-q", remote, other], { encoding: "utf8" });
    assert.equal(clone.status, 0, clone.stderr);
    git(other, ["config", "user.email", "other@example.com"]);
    git(other, ["config", "user.name", "Other"]);
    fs.writeFileSync(path.join(other, "shared.txt"), "remote main\n");
    git(other, ["add", "shared.txt"]);
    git(other, ["commit", "-qm", "advance remote main"]);
    git(other, ["push", "-q", "origin", "HEAD:refs/heads/main"]);
    const r = await runCli(["run", "--id", "land-failed", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate", "--verify-command", "true", "--timeout-ms", "5000"], {
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, "shared.txt"), "packet branch\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nland failure fixture", sessionId: "sid-land-fail" } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const ci = await runCli(["ci", "--id", "land-failed", "--dir", store, "--provider", "github-actions", "--workflow", "ci.yml"], { runGithubActionsCi: fakeGithubCi() });
    assert.equal(ci.code, 0, JSON.stringify(ci));
    const approve = await runCli(["release", "--id", "land-failed", "--dir", store, "--approve", "--by", "reviewer", "--note", "ci passed"]);
    assert.equal(approve.code, 0, JSON.stringify(approve));
    const land = await runCli(["land", "--id", "land-failed", "--dir", store, "--remote", "gitee"]);
    assert.notEqual(land.code, 0, "conflicting remote main must fail land after passing release gate");
    const rec = JSON.parse(fs.readFileSync(path.join(store, "land-failed.json"), "utf8"));
    assert.equal(rec.packets[0].status, "integrated");
    assert.equal(rec.packets[0].landedAt ?? null, null, "failed land must not mark the packet landed");
    assert.match(String(rec.integration?.lastLandError ?? ""), /conflict/i);
    assert.equal(rec.status, "partially_integrated", "land failure must stay visible as partial integration");

    const replan = await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "recovery", "--dir", store]);
    assert.equal(replan.code, 0, JSON.stringify(replan));
    assert.equal(replan.out.packets.length, 1, "unlanded integrated candidate is released back to planning");
    assert.equal(replan.out.packets[0].candidateId, rec.packets[0].candidateId);
    assert.equal(replan.out.packets[0].prior?.landFailed, true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(other, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint gives landed gaps one closure pass, respects repoRoot, and stops after it lands", async () => {
  const repo = makeRepo();
  const otherRepo = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-other-repo-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-closure-"));
  try {
    const writeRecord = (sprintId, record) => {
      fs.writeFileSync(path.join(store, `${sprintId}.json`), JSON.stringify({
        schema: "facet-sprint/1",
        sprintId,
        repoRoot: repo,
        createdAt: 1,
        updatedAt: 1,
        ...record,
      }, null, 2));
    };
    writeRecord("old-landed", {
      status: "partially_integrated",
      integration: { lastLandError: "land merge gitee/main conflict", head: "abc" },
      packets: [
        { id: "pkt-001", candidateId: "story:alpha:us-alpha-one", status: "integrated", landedAt: 10, landedSha: "aaa" },
        { id: "pkt-002", candidateId: "story:alpha:us-alpha-two", status: "integrated" },
      ],
    });
    // A record from another repo must not suppress this repo's candidate.
    fs.writeFileSync(path.join(store, "other-repo.json"), JSON.stringify({
      schema: "facet-sprint/1",
      sprintId: "other-repo",
      repoRoot: otherRepo,
      createdAt: 2,
      updatedAt: 2,
      status: "integrated",
      packets: [{ id: "pkt-001", candidateId: "story:beta:us-beta-one", status: "blocked" }],
    }, null, 2));

    let r = await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "closure-one", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const byCandidate = new Map(r.out.packets.map((p) => [p.candidateId, p]));
    assert.ok(byCandidate.has("story:alpha:us-alpha-one"), "landed gap gets one closure packet");
    assert.equal(byCandidate.get("story:alpha:us-alpha-one").prior?.closure, true);
    assert.equal(byCandidate.get("story:alpha:us-alpha-one").prior?.kind, "story");
    assert.ok(byCandidate.has("story:alpha:us-alpha-two"), "unlanded integrated gap is replanned");
    assert.equal(byCandidate.get("story:alpha:us-alpha-two").prior?.landFailed, true);
    assert.ok(byCandidate.has("story:beta:us-beta-one"), "another repo's blocked record must not suppress candidate");
    const saved = JSON.parse(fs.readFileSync(path.join(store, "closure-one.json"), "utf8"));
    const closurePacket = saved.packets.find((p) => p.candidateId === "story:alpha:us-alpha-one");
    const prompt = buildPacketPrompt(closurePacket, { sprint: saved });
    assert.match(prompt, /收口\/验收模式/, "closure prompt must tell the session not to reimplement blindly");
    assert.match(prompt, /禁止为了过关把蓝图 story 的 status 手改成 verified/);

    // After the closure packet lands, the same landed gap has used its one
    // closure pass and is skipped again instead of looping forever.
    fs.rmSync(path.join(store, "closure-one.json"), { force: true });
    writeRecord("closure-done", {
      status: "integrated",
      integration: { landedSha: "bbb" },
      packets: [{ id: "pkt-001", candidateId: "story:alpha:us-alpha-one", status: "integrated", landedAt: 20, landedSha: "bbb" }],
    });
    r = await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "closure-two", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.packets.some((p) => p.candidateId === "story:alpha:us-alpha-one"), false, "closure is bounded");
    assert.ok(r.out.packets.some((p) => p.candidateId === "story:alpha:us-alpha-two"), "other gaps still plan");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(otherRepo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint --only --force requeues a merge-conflicted packet in a fresh worktree", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-manual-retry-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "manual-retry", "--dir", store]);
    const env = { ...process.env, FACET_SPRINT_CONFLICT_RETRIES: "0", FACET_DOUBAO_STORAGE_PRUNE: "0" };
    const first = await runCli(["run", "--id", "manual-retry", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--auto-integrate", "--no-auto-land", "--timeout-ms", "5000"], {
      env,
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        await new Promise((resolve) => setTimeout(resolve, packet.id === "pkt-001" ? 10 : 60));
        fs.writeFileSync(path.join(packet.worktree, "shared.txt"), `${packet.id}\n`);
        return { ok: true, result: { ok: true, text: `SPRINT_RESULT: DONE\n${packet.id}`, sessionId: `sid-${packet.id}` } };
      },
    });
    assert.equal(first.code, 0, JSON.stringify(first));
    const firstRec = JSON.parse(fs.readFileSync(path.join(store, "manual-retry.json"), "utf8"));
    const conflicted = firstRec.packets.find((p) => p.status === "merge_conflict");
    assert.ok(conflicted, JSON.stringify(firstRec.packets.map((p) => [p.id, p.status, p.lastError])));

    const seenWorktrees = [];
    const second = await runCli(["run", "--id", "manual-retry", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--only", conflicted.id, "--force", "--auto-integrate", "--no-auto-land", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_DOUBAO_STORAGE_PRUNE: "0" },
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        seenWorktrees.push(packet.worktree);
        fs.writeFileSync(path.join(packet.worktree, "shared.txt"), `manual-${packet.id}\n`);
        return { ok: true, result: { ok: true, text: `SPRINT_RESULT: DONE\n${packet.id}`, sessionId: `sid-manual-${packet.id}` } };
      },
    });
    assert.equal(second.code, 0, JSON.stringify(second));
    assert.deepEqual(seenWorktrees, [path.join(firstRec.worktreeRoot, "workbenches", `${conflicted.id}-r1`)]);
    const secondRec = JSON.parse(fs.readFileSync(path.join(store, "manual-retry.json"), "utf8"));
    const retried = secondRec.packets.find((p) => p.id === conflicted.id);
    assert.equal(retried.status, "integrated", JSON.stringify(retried));
    assert.equal(retried.manualRetries, 1);
    assert.equal(retried.retryHistory?.length, 1);
    assert.equal(retried.retryHistory[0].status, "merge_conflict");
    assert.equal(retried.branch, `${conflicted.branch}-r1`);
    assert.equal(secondRec.stats.byStatus.integrated, 2);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint plan replans integration-failed candidates a bounded number of times", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-replan-"));
  try {
    let r = await runCli(["plan", "--repo", repo, "--limit", "3", "--capacity", "3", "--id", "replan-a", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    const ids = r.out.packets.map((p) => p.candidateId);
    const aPath = path.join(store, "replan-a.json");
    const aRec = JSON.parse(fs.readFileSync(aPath, "utf8"));
    aRec.packets[0].status = "verify_failed";
    aRec.packets[1].status = "integrated";
    aRec.packets[2].status = "integrated";
    fs.writeFileSync(aPath, JSON.stringify(aRec, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "replan-b", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 1, "verify_failed candidate is replanned once");
    assert.equal(r.out.packets[0].candidateId, ids[0]);
    const bPath = path.join(store, "replan-b.json");
    const bRec = JSON.parse(fs.readFileSync(bPath, "utf8"));
    bRec.packets[0].status = "merge_conflict";
    fs.writeFileSync(bPath, JSON.stringify(bRec, null, 2) + "\n");

    r = await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "replan-c", "--dir", store]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.total, 0, "candidate is excluded after the bounded failure replans");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("sprint close-packet and waive-document audited maintenance operations", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-closeout-"));
  try {
    const sprint = {
      schema: "facet-sprint/1",
      sprintId: "sprint-closeout",
      mode: "fast-sprint",
      status: "partially_integrated",
      createdAt: 1,
      updatedAt: 2,
      packets: [
        {
          id: "pkt-failed",
          status: "failed",
          documentResults: [
            { id: "change-summary", required: true, status: "pending" },
            { id: "architecture-impact", required: false, status: "not_applicable" },
          ],
        },
        {
          id: "pkt-integrated",
          status: "integrated",
          documentResults: [
            { id: "change-summary", required: true, status: "present" },
            { id: "architecture-impact", required: false, when: "architecture_changed", status: "missing" },
            { id: "other-required", required: true, status: "missing" },
          ],
        },
        {
          id: "pkt-running",
          status: "running",
          documentResults: [{ id: "change-summary", required: true, status: "pending" }],
        },
      ],
    };
    fs.writeFileSync(path.join(dir, "sprint-closeout.json"), JSON.stringify(sprint, null, 2));

    const dry = await runCli(["close-packet", "--id", "sprint-closeout", "--packet", "pkt-failed", "--note", "历史停滞包关闭", "--dir", dir]);
    assert.equal(dry.code, 0);
    assert.equal(dry.out.dryRun, true);
    assert.equal(dry.out.closed.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "sprint-closeout.json"), "utf8")).packets[0].status, "failed");

    const closed = await runCli(["close-packet", "--id", "sprint-closeout", "--packet", "pkt-failed,pkt-running", "--note", "历史停滞包关闭", "--by", "tester", "--write", "--dir", dir]);
    assert.equal(closed.code, 0);
    assert.equal(closed.out.closed.length, 1);
    assert.deepEqual(closed.out.skipped, [{ id: "pkt-running", reason: "PACKET_NOT_CLOSEABLE", status: "running" }]);
    let saved = JSON.parse(fs.readFileSync(path.join(dir, "sprint-closeout.json"), "utf8"));
    assert.equal(saved.packets[0].status, "canceled");
    assert.equal(saved.packets[0].canceledBy, "tester");
    assert.equal(saved.packets[0].documentResults[0].status, "not_applicable");
    assert.equal(saved.packets[0].documentResults[0].closedFromStatus, "pending");
    assert.equal(saved.packets[0].documentResults[1].status, "not_applicable");
    assert.equal(saved.packetCloseLog.length, 1);

    const required = await runCli(["waive-document", "--id", "sprint-closeout", "--packet", "pkt-integrated", "--doc", "other-required", "--note", "不应豁免", "--write", "--dir", dir]);
    assert.equal(required.code, 1);
    assert.equal(required.err.error.code, "DOCUMENT_REQUIRED_NOT_WAIVABLE");

    const waived = await runCli(["waive-document", "--id", "sprint-closeout", "--packet", "pkt-integrated", "--doc", "architecture-impact", "--note", "证据归档类 change 复核不触发架构影响", "--by", "tester", "--write", "--dir", dir]);
    assert.equal(waived.code, 0);
    assert.equal(waived.out.fromStatus, "missing");
    assert.equal(waived.out.toStatus, "not_applicable");
    saved = JSON.parse(fs.readFileSync(path.join(dir, "sprint-closeout.json"), "utf8"));
    const doc = saved.packets[1].documentResults.find((d) => d.id === "architecture-impact");
    assert.equal(doc.status, "not_applicable");
    assert.equal(doc.waivedFromStatus, "missing");
    assert.equal(doc.waivedBy, "tester");
    assert.equal(saved.documentWaiverLog.length, 1);
    assert.equal(saved.packets[1].documentWaiverLog.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("sprint close-packet retires obsolete queued packets and settles the sprint status", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-close-queued-"));
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-close-queued-repo-"));
  try {
    // live-change is still open in openspec/changes; obsolete-change is gone
    // (delivered and archived by another lane).
    fs.mkdirSync(path.join(repo, "openspec", "changes", "live-change"), { recursive: true });
    const sprint = {
      schema: "facet-sprint/1",
      sprintId: "sprint-close-queued",
      repoRoot: repo,
      mode: "fast-sprint",
      status: "partially_integrated",
      createdAt: 1,
      updatedAt: 2,
      integration: { headSha: "a".repeat(40), branch: "sprint/sprint-close-queued/integration" },
      packets: [
        { id: "pkt-integrated", status: "integrated", landedSha: "b".repeat(40), landedAt: 3 },
        { id: "pkt-queued-obsolete", status: "queued", changeId: "obsolete-change" },
        { id: "pkt-queued-open", status: "queued", changeId: "live-change" },
      ],
    };
    fs.writeFileSync(path.join(dir, "sprint-close-queued.json"), JSON.stringify(sprint, null, 2));

    const guarded = await runCli(["close-packet", "--id", "sprint-close-queued", "--packet", "pkt-queued-open", "--note", "change 仍在 openspec/changes 中，不应关闭", "--by", "tester", "--write", "--dir", dir]);
    assert.equal(guarded.code, 0, JSON.stringify(guarded));
    assert.equal(guarded.out.closed.length, 0);
    assert.equal(guarded.out.skipped[0].reason, "CHANGE_STILL_OPEN");

    const retired = await runCli(["close-packet", "--id", "sprint-close-queued", "--packet", "pkt-queued-obsolete", "--note", "并行归档批次已交付并归档该 change", "--by", "tester", "--write", "--dir", dir]);
    assert.equal(retired.code, 0, JSON.stringify(retired));
    assert.equal(retired.out.closed.length, 1);
    assert.equal(retired.out.closed[0].fromStatus, "queued");
    let saved = JSON.parse(fs.readFileSync(path.join(dir, "sprint-close-queued.json"), "utf8"));
    const obsolete = saved.packets.find((p) => p.id === "pkt-queued-obsolete");
    assert.equal(obsolete.status, "canceled");
    assert.equal(obsolete.closedFromStatus, "queued");
    assert.equal(obsolete.canceledBy, "tester");
    assert.match(obsolete.cancelNote, /归档/);
    assert.equal(obsolete.cancelLog[0].source, "close-packet");
    assert.equal(saved.status, "partially_integrated", "an open queued packet still keeps the sprint open");

    fs.rmSync(path.join(repo, "openspec", "changes", "live-change"), { recursive: true, force: true });
    const finalClose = await runCli(["close-packet", "--id", "sprint-close-queued", "--packet", "pkt-queued-open", "--note", "同批归档批次已交付并归档该 change", "--by", "tester", "--write", "--dir", dir]);
    assert.equal(finalClose.code, 0, JSON.stringify(finalClose));
    assert.equal(finalClose.out.closed.length, 1);
    saved = JSON.parse(fs.readFileSync(path.join(dir, "sprint-close-queued.json"), "utf8"));
    assert.equal(saved.status, "integrated", "settling the last queued packet closes the sprint without a follow-up run");
    assert.deepEqual(saved.stats.byStatus, { integrated: 1, canceled: 2 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

function centralVerifyModeAndCommand(recordPath, { command, batchSize = 6, timeoutMs = 60000 }) {
  const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
  rec.modeSnapshot = {
    ...(rec.modeSnapshot ?? {}),
    execution: {
      ...(rec.modeSnapshot?.execution ?? {}),
      autoIntegrate: true,
      autoLand: false,
      landRemote: "gitee",
      centralVerify: { command, timeoutMs, batchSize, required: true },
    },
    method: {
      ...(rec.modeSnapshot?.method ?? {}),
      gates: [{ id: "integration", stage: "land", title: "串行集成与验证通过", type: "auto", required: true, check: "integration-verify" }],
    },
  };
  fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");
}

function centralVerifyTestCommand({ counterFile, ok = true, runId = 4242 } = {}) {
  const script = `const fs=require("fs");if(process.env.COUNT_FILE)fs.appendFileSync(process.env.COUNT_FILE,process.env.TIDE_SPRINT_ID+"|"+process.env.TIDE_SPRINT_BATCH_ID+"|"+process.env.TIDE_SPRINT_PACKET_IDS+"\\n");console.log(JSON.stringify({schema:"tide-sprint-central-verify/1",ok:${ok ? "true" : "false"},conclusion:"${ok ? "success" : "failure"}",runId:${runId},runUrl:"https://github.com/FindDataTechnology/platform/actions/runs/${runId}",jobs:[{name:"unit",status:"completed",conclusion:"${ok ? "success" : "failure"}"}]}));`;
  return `COUNT_FILE=${JSON.stringify(counterFile)} node -e '${script}'${ok ? "" : "; exit 1"}`;
}

test("facet sprint central verify runs as the batch CI receipt and releases explicitly to main", async () => {
  const repo = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-remote-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-central-pass-"));
  const counterFile = path.join(store, "counter.log");
  try {
    git(remote, ["init", "--bare", "-q"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(repo, ["remote", "add", "gitee", remote]);
    git(repo, ["push", "-q", "gitee", "HEAD:refs/heads/main"]);
    const beforeMain = git(remote, ["rev-parse", "refs/heads/main"]);
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "central-pass", "--dir", store]);
    const recordPath = path.join(store, "central-pass.json");
    centralVerifyModeAndCommand(recordPath, { command: centralVerifyTestCommand({ counterFile, ok: true, runId: 4242 }), batchSize: 2 });
    const r = await runCli(["run", "--id", "central-pass", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--auto-integrate", "--timeout-ms", "5000"], {
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\ncentral batch", sessionId: `sid-${packet.id}` } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.integration?.landedSha ?? null, null, "run must never auto-land");
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), beforeMain, "batch CI must run before main moves");
    let rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(rec.packets.length, 2);
    assert.equal(fs.existsSync(counterFile), false, "no central CI before explicit facet sprint ci");

    const ci = await runCli(["ci", "--id", "central-pass", "--dir", store]);
    assert.equal(ci.code, 0, JSON.stringify(ci));
    assert.equal(ci.out.provider, "github-actions");
    assert.equal(ci.out.ciRun.provider, "github-actions");
    assert.equal(ci.out.ciRun.status, "passed");
    assert.equal(ci.out.ciRun.runId, 4242);
    assert.equal(ci.out.ciRun.sha, integrationHeadSha(rec));
    assert.match(ci.out.ciRun.runUrl, /actions\/runs\/4242/);
    assert.match(ci.out.ciRun.logTail, /tide-sprint-central-verify/);
    const counterLines = fs.readFileSync(counterFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
    assert.equal(counterLines.length, 1, "central verifier ran exactly once for both packets");
    assert.match(counterLines[0], /^central-pass\|[^|]+\|pkt-001,pkt-002$/);
    rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(rec.integration.verifications.length, 1);
    const v = rec.integration.verifications[0];
    assert.equal(v.status, "passed");
    assert.equal(v.verifier.runId, 4242);
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), beforeMain, "ci alone does not land");

    const rel = await runCli(["release", "--id", "central-pass", "--dir", store, "--approve", "--by", "tester", "--land", "--land-remote", "gitee"]);
    assert.equal(rel.code, 0, JSON.stringify(rel));
    assert.equal(rel.out.released, true);
    rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(rec.releases[0]?.approvedBy, "tester");
    for (const packet of rec.packets) {
      assert.equal(packet.status, "integrated");
      assert.ok(packet.landedAt && packet.landedSha, "packet marked landed after explicit release");
    }
    const remoteFiles = git(remote, ["ls-tree", "-r", "--name-only", "main"]).split(/\r?\n/);
    assert.ok(remoteFiles.includes("pkt-001.txt"), remoteFiles.join(","));
    assert.ok(remoteFiles.includes("pkt-002.txt"), remoteFiles.join(","));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint central verify failure leaves main untouched, blocks release, and explicit retry can pass", async () => {
  const repo = makeRepo();
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-remote-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-central-red-"));
  const counterFile = path.join(store, "counter.log");
  try {
    git(remote, ["init", "--bare", "-q"]);
    git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    git(repo, ["remote", "add", "gitee", remote]);
    git(repo, ["push", "-q", "gitee", "HEAD:refs/heads/main"]);
    const beforeMain = git(remote, ["rev-parse", "refs/heads/main"]);
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "central-red", "--dir", store]);
    const recordPath = path.join(store, "central-red.json");
    centralVerifyModeAndCommand(recordPath, { command: centralVerifyTestCommand({ counterFile, ok: false, runId: 5001 }), batchSize: 2 });
    const r = await runCli(["run", "--id", "central-red", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--auto-integrate", "--timeout-ms", "5000"], {
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nred batch", sessionId: `sid-${packet.id}` } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    const ci = await runCli(["ci", "--id", "central-red", "--dir", store]);
    assert.equal(ci.code, 1, JSON.stringify(ci));
    assert.equal(ci.out.ok, false);
    assert.equal(ci.out.ciRun.status, "failed");
    assert.equal(ci.out.error?.code, "CI_FAILED");
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), beforeMain, "red central verification must not move main");
    let rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(rec.integration.verifications.length, 1);
    assert.equal(rec.integration.verifications[0].status, "failed");
    assert.equal(rec.integration.verifications[0].verifier.runId, 5001);
    for (const packet of rec.packets) {
      assert.equal(packet.status, "integrated");
      assert.equal(packet.landedAt ?? null, null, "not landed on red batch");
    }
    const counterLines = fs.readFileSync(counterFile, "utf8").trim().split(/\r?\n/).filter(Boolean);
    assert.equal(counterLines.length, 1, "red batch verifier ran once, not per packet");
    const files = git(remote, ["ls-tree", "-r", "--name-only", "main"]).split(/\r?\n/);
    assert.equal(files.some((f) => f.endsWith(".txt") && f.startsWith("pkt-")), false, "packet files not pushed on red batch");

    const blocked = await runCli(["release", "--id", "central-red", "--dir", store, "--approve", "--by", "tester", "--land", "--land-remote", "gitee"]);
    assert.equal(blocked.code, 1, JSON.stringify(blocked));
    assert.equal(blocked.err?.error?.code, "RELEASE_GATE_REQUIRED");
    assert.equal(git(remote, ["rev-parse", "refs/heads/main"]), beforeMain, "failed CI cannot be released");

    // A second `run` with no new integrated work must not hammer CI again.
    const again = await runCli(["run", "--id", "central-red", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--auto-integrate", "--timeout-ms", "5000"], { sleep: async () => {}, runChatTurn: async () => { throw new Error("no work expected"); } });
    assert.equal(again.code, 0, JSON.stringify(again));
    assert.equal(fs.readFileSync(counterFile, "utf8").trim().split(/\r?\n/).filter(Boolean).length, 1, "no automatic retry without explicit facet sprint ci");

    // Explicit re-run of batch CI with a fixed verifier command on the same integration head.
    const fixedCounter = path.join(store, "fixed-counter.log");
    const fixedCi = await runCli(["ci", "--id", "central-red", "--dir", store, "--verify-command", centralVerifyTestCommand({ counterFile: fixedCounter, ok: true, runId: 5002 })]);
    assert.equal(fixedCi.code, 0, JSON.stringify(fixedCi));
    assert.equal(fixedCi.out.ciRun.status, "passed");
    rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(rec.integration.verifications.length, 2);
    assert.equal(rec.integration.verifications[1].status, "passed");
    assert.equal(rec.integration.verifications[1].verifier.runId, 5002);

    const release = await runCli(["release", "--id", "central-red", "--dir", store, "--approve", "--by", "tester", "--land", "--land-remote", "gitee"]);
    assert.equal(release.code, 0, JSON.stringify(release));
    assert.ok(git(remote, ["ls-tree", "-r", "--name-only", "main"]).includes("pkt-001.txt"));
    const after = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    assert.equal(after.packets.every((p) => p.landedAt && p.landedSha), true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(remote, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("Tide ACP child env gets a startup timeout floor even without launcher", () => {
  const inherited = withTideAcpStartupTimeout({ PATH: "/bin" });
  assert.equal(inherited.PATH, "/bin");
  assert.equal(inherited.ACP_STARTUP_TIMEOUT_MS, String(TIDE_ACP_STARTUP_TIMEOUT_MS_DEFAULT));

  const invalid = withTideAcpStartupTimeout({ ACP_STARTUP_TIMEOUT_MS: "not-a-number" });
  assert.equal(invalid.ACP_STARTUP_TIMEOUT_MS, String(TIDE_ACP_STARTUP_TIMEOUT_MS_DEFAULT));

  const explicit = withTideAcpStartupTimeout({ ACP_STARTUP_TIMEOUT_MS: "45000" });
  assert.equal(explicit.ACP_STARTUP_TIMEOUT_MS, "45000", "explicit user tuning must be preserved");
});

test("facet sprint cleanup --prune-branches deletes sprint branches already merged into main", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-prune-branches-"));
  try {
    const plan = await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "cleanup-prune", "--dir", store]);
    assert.equal(plan.code, 0, JSON.stringify(plan));
    // A packet branch already contained in main.
    const headSha = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["branch", "sprint/cleanup-prune/pkt-001", headSha]);
    // A packet branch with a commit that never reached main.
    git(repo, ["checkout", "-q", "-b", "sprint/cleanup-prune/pkt-002"]);
    fs.writeFileSync(path.join(repo, "wip-only.txt"), "not merged\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "wip only"]);
    git(repo, ["checkout", "-q", "main"]);

    const r = await runCli(["cleanup", "--id", "cleanup-prune", "--dir", store, "--prune-branches"]);
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.prunedBranches, 1, JSON.stringify(r.out));
    assert.deepEqual(r.out.prunedBranchNames, ["sprint/cleanup-prune/pkt-001"]);
    const left = git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/sprint/"]);
    assert.equal(left, "sprint/cleanup-prune/pkt-002", "unmerged branch must be kept");

    // Without the flag nothing is pruned.
    const plain = await runCli(["cleanup", "--id", "cleanup-prune", "--dir", store]);
    assert.equal(plain.code, 0, JSON.stringify(plain));
    assert.equal(plain.out.prunedBranches, undefined);
    assert.ok(git(repo, ["for-each-ref", "--format=%(refname:short)", "refs/heads/sprint/"]).includes("sprint/cleanup-prune/pkt-002"));
  } finally {
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("facet sprint retries an interrupted (timed-out) packet in the same run instead of idling until drain", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-interrupted-retry-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "interrupted-retry", "--dir", store]);
    const calls = [];
    const r = await runCli(["run", "--id", "interrupted-retry", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_RETRY_DELAY_MS: "0" },
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        calls.push(packet.id);
        const attempt = calls.filter((id) => id === packet.id).length;
        if (packet.id === "pkt-001" && attempt === 1) {
          return { ok: false, timedOut: true, result: null, stdout: "", stderr: "" };
        }
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(calls.filter((id) => id === "pkt-001").length, 2, JSON.stringify(calls));
    assert.equal(r.out.stats.byStatus.awaiting_integration, 2, JSON.stringify(r.out.stats));
    const rec = JSON.parse(fs.readFileSync(path.join(store, "interrupted-retry.json"), "utf8"));
    const p1 = rec.packets.find((p) => p.id === "pkt-001");
    assert.equal(p1.status, "awaiting_integration");
    assert.equal(p1.recoveryCount, 1);
    assert.ok((p1.recoveryLog ?? []).some((e) => e.by === "runner" && e.fromStatus === "interrupted" && e.toStatus === "queued"));
    assert.equal(p1.workflowState, "awaiting_integration");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint requeues ACP session/new permission-mode unavailable errors instead of failing packets", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-perm-mode-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "perm-mode", "--dir", store]);
    let calls = 0;
    const r = await runCli(["run", "--id", "perm-mode", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: {
        ...process.env,
        FACET_SPRINT_RETRY_DELAY_MS: "0",
        FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD: "10",
      },
      sleep: async () => {},
      runChatTurn: async () => {
        calls += 1;
        return { ok: false, result: { ok: false, sessionId: null, text: "" }, stderr: "facet: ACP session/new The requested permission mode is unavailable." };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    // 2 个包 × (首发 1 + in-run 重试 2) = 6：requeue 的包会放回队列再试，但单包 in-run
    // 重试有上限（FACET_SPRINT_IN_RUN_PACKET_RETRIES 默认 2），超过就搁置留到下一轮 run，
    // 不会无限空转。
    assert.equal(calls, 6);
    assert.equal(r.out.stats.byStatus.failed ?? 0, 0, "systemic permission-mode errors must not burn packets into failed");
    assert.equal(r.out.stats.byStatus.queued, 2, JSON.stringify(r.out.stats));
    const rec = JSON.parse(fs.readFileSync(path.join(store, "perm-mode.json"), "utf8"));
    assert.ok(rec.packets.every((p) => p.status === "queued"));
    assert.ok(rec.packets.every((p) => /systemic_acp_failure/.test(String(p.lastError ?? ""))));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint re-dispatches systemically requeued packets instead of letting the worker pool drain", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-requeue-redispatch-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "1", "--id", "requeue-redispatch", "--dir", store]);
    const calls = [];
    const r = await runCli(["run", "--id", "requeue-redispatch", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      env: { ...process.env, FACET_SPRINT_RETRY_DELAY_MS: "0", FACET_SPRINT_SYSTEMIC_FAILURE_THRESHOLD: "10" },
      sleep: async () => {},
      runChatTurn: async ({ packet }) => {
        const n = calls.filter((id) => id === packet.id).length + 1;
        calls.push(packet.id);
        if (n === 1) {
          return { ok: false, result: { ok: false, sessionId: null, text: "" }, stderr: "facet: ACP session/new The requested permission mode is unavailable." };
        }
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id } };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    // 旧实现里第一个包被 systemic requeue 后 worker 直接取下一个、queue 取空就 return，
    // 两个包永远拿不到第二次机会（正是 2027-01-02 22 queued + 10 interrupted 卡死的样子）。
    assert.equal(r.out.stats.byStatus.awaiting_integration, 2, JSON.stringify(r.out.stats));
    assert.deepEqual([...calls].sort(), ["pkt-001", "pkt-001", "pkt-002", "pkt-002"]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint plan turns domain-pattern rollout gaps into packets for an adopted project repo", async () => {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-dp-repo-"));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-dp-store-"));
  try {
    git(repo, ["init", "-q", "-b", "main"]);
    git(repo, ["config", "user.email", "test@example.com"]);
    git(repo, ["config", "user.name", "Test"]);
    fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
    const applied = applyProjectPattern({ root: ROOT, project: repo, domain: "serious-text", write: true });
    assert.equal(applied.ok, true, JSON.stringify(applied).slice(0, 300));
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "adopt serious-text pattern"]);
    const env = { ...process.env, TIDE_DEV_MODES_DIR: path.join(ROOT, "modes") };

    let r = await runCli(["plan", "--repo", repo, "--mode", "orchestration-solution", "--limit", "18", "--capacity", "18", "--id", "dp-plan", "--dir", store], { env });
    assert.equal(r.code, 0, JSON.stringify(r).slice(0, 500));
    const audit = auditProjectPattern({ root: ROOT, project: repo, domain: "serious-text" });
    assert.ok(audit.counts.modulesPending > 0);
    assert.equal(r.out.stats.total, audit.counts.modulesPending);
    assert.equal(r.out.scan.domainPatterns.applicable, true);
    assert.equal(r.out.scan.domainPatterns.modulesPending, audit.counts.modulesPending);
    const rec = JSON.parse(fs.readFileSync(path.join(store, "dp-plan.json"), "utf8"));
    assert.equal(rec.packets.length, audit.counts.modulesPending);
    assert.ok(rec.packets.every((p) => p.source === "domain_pattern" && p.candidateId.startsWith("domain-pattern:serious-text:")));

    r = await runCli(["plan", "--repo", repo, "--mode", "orchestration-solution", "--no-domain-patterns", "--limit", "18", "--capacity", "18", "--id", "dp-plan-off", "--dir", store], { env });
    assert.equal(r.code, 0, JSON.stringify(r).slice(0, 500));
    assert.equal(r.out.stats.total, 0);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint reuses a finished packet's worktree for the next packet instead of a fresh checkout", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-pool-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "1", "--id", "pool-sprint", "--dir", store]);
    const inodes = {};
    const turn = (label) => async ({ packet }) => {
      inodes[label] = fs.statSync(packet.worktree).ino;
      fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
      return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id } };
    };
    let r = await runCli(["run", "--id", "pool-sprint", "--dir", store, "--capacity", "1", "--only", "pkt-001", "--harness", "doubao-acp", "--auto-integrate", "--verify-command", "true", "--timeout-ms", "5000"], { runChatTurn: turn("pkt-001"), sleep: async () => {} });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.worktreePool.enabled, true, JSON.stringify(r.out.worktreePool));
    assert.equal(r.out.worktreePool.returned, 1, "integrated packet's checkout is parked in the run pool");
    const poolRoot = path.join(store, "pool-sprint", "pool");
    assert.equal(fs.existsSync(path.join(store, "pool-sprint", "workbenches", "pkt-001")), false, "packet checkout moved out of workbenches into the pool");
    assert.ok(fs.existsSync(poolRoot) && fs.readdirSync(poolRoot).length === 1, "one parked slot");
    let freshCalls = 0;
    r = await runCli(["run", "--id", "pool-sprint", "--dir", store, "--capacity", "1", "--only", "pkt-002", "--harness", "doubao-acp", "--auto-integrate", "--verify-command", "true", "--timeout-ms", "5000"], {
      runChatTurn: turn("pkt-002"),
      sleep: async () => {},
      ensureWorktreeAsync: async ({ repo: targetRepo, baseRef, worktree }) => {
        freshCalls += 1;
        git(targetRepo, ["worktree", "add", "--detach", worktree, baseRef]);
        return { created: true, worktree };
      },
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.worktreePool.reused, 1, "second packet takes over the parked checkout");
    assert.equal(freshCalls, 0, "no fresh git worktree add for the recycled checkout");
    assert.equal(inodes["pkt-002"], inodes["pkt-001"], "same directory inode: the checkout was moved, not recreated");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint loop reclaims the run's workbenches once no packet is left to resume", async () => {
  const repo = makeRepo();
  const keepRepo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-finalize-"));
  try {
    const runChatTurn = async ({ packet }) => {
      fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), `work for ${packet.id}\n`);
      return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented " + packet.id } };
    };
    let r = await runCli(["loop", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "fin-sprint", "--dir", store, "--harness", "doubao-acp", "--timeout-ms", "5000"], { runChatTurn, sleep: async () => {} });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.integrated, 2, JSON.stringify(r.out));
    assert.ok(r.out.finalized, "loop reports the cleanup it ran");
    assert.ok(r.out.finalized.removed >= 2, JSON.stringify(r.out.finalized));
    const wbRoot = path.join(store, "fin-sprint", "workbenches");
    assert.equal(fs.existsSync(wbRoot) ? fs.readdirSync(wbRoot).length : 0, 0, "packet/integration checkouts reclaimed at run end");
    const poolRoot = path.join(store, "fin-sprint", "pool");
    assert.equal(fs.existsSync(poolRoot) ? fs.readdirSync(poolRoot).length : 0, 0, "parked pool slots reclaimed with the run");
    // Opt-out keeps the old behaviour for callers that still need the checkouts.
    r = await runCli(["loop", "--repo", keepRepo, "--limit", "1", "--capacity", "1", "--id", "keep-sprint", "--dir", store, "--harness", "doubao-acp", "--timeout-ms", "5000", "--no-auto-cleanup"], { runChatTurn, sleep: async () => {} });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.finalized, undefined);
    const keepWb = path.join(store, "keep-sprint", "workbenches");
    assert.ok(fs.existsSync(keepWb) && fs.readdirSync(keepWb).length >= 1, "--no-auto-cleanup leaves workbenches in place");
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(keepRepo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint recovers a stale locked worktree registration before dispatching", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-stale-wt-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "1", "--capacity", "1", "--id", "stale-wt", "--dir", store]);
    const wt = path.join(store, "stale-wt", "workbenches", "pkt-001");
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    git(repo, ["worktree", "add", "--detach", "--lock", wt, "HEAD"]);
    // Simulate a cleanup that removed the checkout but left a locked admin
    // entry behind: `git worktree prune` skips locked registrations, so the
    // next `worktree add` for this path used to fail forever.
    fs.rmSync(wt, { recursive: true, force: true });
    const r = await runCli(["run", "--id", "stale-wt", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--auto-integrate", "--verify-command", "true", "--timeout-ms", "5000"], {
      runChatTurn: async ({ packet }) => {
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.equal(r.out.stats.byStatus.integrated, 1, JSON.stringify(r.out));
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("facet sprint run auto-requeues retryable failed packets with a bound", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-loop-retry-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "loop-retry", "--dir", store]);
    const recPath = path.join(store, "loop-retry.json");
    const rec = JSON.parse(fs.readFileSync(recPath, "utf8"));
    rec.packets[0].status = "failed";
    rec.packets[0].failureKind = "infra";
    rec.packets[0].lastError = "worktree add failed for pkt-001: fatal: Unable to create index.lock";
    rec.packets[1].status = "failed";
    rec.packets[1].failureKind = "candidate";
    rec.packets[1].lastError = "agent gave up without a recognizable runtime problem";
    fs.writeFileSync(recPath, JSON.stringify(rec, null, 2) + "\n");
    const seen = [];
    const r = await runCli(["run", "--id", "loop-retry", "--dir", store, "--capacity", "2", "--harness", "doubao-acp", "--auto-integrate", "--verify-command", "true", "--timeout-ms", "5000"], {
      runChatTurn: async ({ packet }) => {
        seen.push(packet.id);
        fs.writeFileSync(path.join(packet.worktree, `${packet.id}.txt`), "ok\n");
        return { ok: true, result: { ok: true, text: "SPRINT_RESULT: DONE\nimplemented" } };
      },
      sleep: async () => {},
    });
    assert.equal(r.code, 0, JSON.stringify(r));
    assert.deepEqual(seen, ["pkt-001"], "only the retryable failed packet is auto-requeued; candidate stays terminal");
    assert.equal(r.out.autoRetried, 1, JSON.stringify(r.out));
    const after = JSON.parse(fs.readFileSync(recPath, "utf8"));
    const retried = after.packets.find((p) => p.id === "pkt-001");
    assert.equal(retried.status, "integrated");
    assert.equal(retried.autoRetryCount, 1);
    assert.equal(after.packets.find((p) => p.id === "pkt-002").status, "failed");
    // Once the packet used its automatic retry, the next failure stays terminal.
    retried.status = "failed";
    retried.failureKind = "infra";
    retried.lastError = "commit failed: fatal: Unable to create index.lock: File exists";
    fs.writeFileSync(recPath, JSON.stringify(after, null, 2) + "\n");
    const bounded = await runCli(["run", "--id", "loop-retry", "--dir", store, "--capacity", "1", "--harness", "doubao-acp", "--timeout-ms", "5000"], {
      runChatTurn: async () => { throw new Error("should not run"); },
      sleep: async () => {},
    });
    assert.equal(bounded.code, 0, JSON.stringify(bounded));
    assert.equal(bounded.out.skipped, true, JSON.stringify(bounded.out));
    assert.equal(bounded.out.autoRetried ?? 0, 0);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});

test("integration whitespace gate judges the packet's own commit, not the lineage it inherited", () => {
  const repo = makeRepo();
  try {
    const fork = git(repo, ["rev-parse", "HEAD"]);
    // 仓库里早就有、带尾随空格且不是任何包写的证据文件（真实案例：
    // verification/iterations 下 6309 个证据 html）。
    fs.mkdirSync(path.join(repo, "verification", "iterations", "x"), { recursive: true });
    fs.writeFileSync(path.join(repo, "verification", "iterations", "x", "customer-view.html"), "<p>ok</p>  \n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "evidence: pre-existing artifact with trailing spaces"]);
    // 包分支基于这个更新的仓库状态（继承那个脏文件），自己的提交是干净的。
    git(repo, ["checkout", "-q", "-b", "pkt-clean"]);
    fs.writeFileSync(path.join(repo, "pkt-clean.txt"), "work\n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "pkt-clean: packet's own clean change"]);
    const cleanTip = git(repo, ["rev-parse", "HEAD"]);
    assert.equal(
      packetWhitespaceFailure(repo, { commitSha: cleanTip, preMerge: fork, branch: "pkt-clean" }),
      null,
      "inherited lineage whitespace must not fail the packet",
    );
    // 负例：包自己写了尾随空格，仍然必须被拦。
    fs.writeFileSync(path.join(repo, "dirty.txt"), "bad  \n");
    git(repo, ["add", "."]);
    git(repo, ["commit", "-qm", "pkt-clean: packet's own dirty change"]);
    const dirtyTip = git(repo, ["rev-parse", "HEAD"]);
    assert.match(
      packetWhitespaceFailure(repo, { commitSha: dirtyTip, preMerge: fork, branch: "pkt-clean" }) ?? "",
      /trailing whitespace/,
    );
    // 没有可用的包提交信息时退回合并范围检查，行为保持原样。
    assert.match(
      packetWhitespaceFailure(repo, { commitSha: null, preMerge: fork, branch: "pkt-clean" }) ?? "",
      /trailing whitespace/,
    );
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("spawnFacetTurn restarts the turn clock once the ACP session is ready (init-gate wait is not work budget)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-turn-ready-"));
  const script = path.join(dir, "fake-chat.mjs");
  const marker = path.join(dir, ".facet-acp-sessions.json");
  // 假 chat：300ms 时（相当于 init 闸放行、session/new 建好）写 ready 标记，然后
  // 等测试写 `go` 文件才退出。不用固定延时退出——延时退出要靠"重置后的计时器一定
  // 晚于它"来赢，在本机 load 15–27 时余量只有 300ms，同一份代码实测 4.0s / 通过
  // 两种结果都出现过（flaky）。改成外部信号后余量由 timeoutMs 决定，与负载无关。
  const goFile = path.join(dir, "go");
  fs.writeFileSync(script, `
import fs from "node:fs";
const marker = process.argv[2];
const go = process.argv[3];
if (marker !== "none") setTimeout(() => { fs.writeFileSync(marker, JSON.stringify({ sid: "s1" })); }, 300);
const poll = setInterval(() => {
  if (go && fs.existsSync(go)) {
    clearInterval(poll);
    console.log(JSON.stringify({ ok: true, text: "SPRINT_RESULT: DONE" }));
    process.exit(0);
  }
}, 50);
`.trimStart());
  try {
    // 没有 ready 标记：2000ms 超时到点杀掉（2700ms 的完成来不及）。
    const killed = await spawnFacetTurn({ facetScript: script, args: ["none"], cwd: dir, timeoutMs: 2000, env: process.env });
    assert.equal(killed.timedOut, true, "without a ready marker the turn timeout still fires");
    // 有 ready 标记：300ms 写标记 → 1s 轮询看到后重置计时器；测试在标记出现后再放行
    // 退出，所以"重置后的 2000ms 预算远大于收尾耗时"这件事本身不受负载影响。
    const pending = spawnFacetTurn({
      facetScript: script, args: [marker, goFile], cwd: dir, timeoutMs: 2000, env: process.env,
      readyMarker: marker, readySince: Date.now(),
    });
    const waitStart = Date.now();
    while (!fs.existsSync(marker)) {
      assert.ok(Date.now() - waitStart < 15000, "fake chat must signal readiness");
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    fs.writeFileSync(goFile, "go\n");
    const out = await pending;
    assert.equal(out.timedOut, false, "timeout must be reset after the session becomes ready");
    assert.equal(out.ok, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("spawnFacetTurn settles on child exit even if a detached grandchild inherited stdout/stderr", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-turn-inherited-pipe-"));
  const script = path.join(dir, "fake-chat.mjs");
  const gcPidFile = path.join(dir, "grandchild.pid");
  fs.writeFileSync(script, `
import { spawn } from "node:child_process";
import fs from "node:fs";
const gc = spawn(process.execPath, ["-e", "setTimeout(() => {}, 8000)"], { detached: true, stdio: ["ignore", 1, 2] });
fs.writeFileSync(process.argv[2], String(gc.pid));
gc.unref();
console.log(JSON.stringify({ ok: true, text: "done with inherited pipe" }));
process.exit(0);
`.trimStart());
  let gcPid = 0;
  try {
    const started = Date.now();
    const out = await spawnFacetTurn({ facetScript: script, args: [gcPidFile], cwd: dir, timeoutMs: 10000, env: process.env });
    const elapsed = Date.now() - started;
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(out.result?.text, "done with inherited pipe");
    assert.ok(elapsed < 3500, `exit must settle without waiting for the inherited pipe (took ${elapsed}ms)`);
    try { gcPid = Number(fs.readFileSync(gcPidFile, "utf8")) || 0; } catch { /* ignore */ }
  } finally {
    if (gcPid) { try { process.kill(gcPid, "SIGKILL"); } catch { /* already gone */ } }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cleanup never sweeps a crashed running sprint or its verify_failed/blocked worktrees", async () => {
  const repo = makeRepo();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "facet-sprint-preserve-wip-"));
  try {
    await runCli(["plan", "--repo", repo, "--limit", "2", "--capacity", "2", "--id", "wip-keep", "--dir", store]);
    const recordPath = path.join(store, "wip-keep.json");
    const rec = JSON.parse(fs.readFileSync(recordPath, "utf8"));
    const wbRoot = path.join(store, "wip-keep", "workbenches");
    rec.status = "running";
    const statuses = ["verify_failed", "blocked"];
    rec.packets.slice(0, 2).forEach((pkt, i) => {
      const wt = path.join(wbRoot, pkt.id);
      git(repo, ["worktree", "add", "--detach", wt, "HEAD"]);
      fs.writeFileSync(path.join(wt, "wip.txt"), `recoverable ${statuses[i]}\n`);
      pkt.status = statuses[i];
      pkt.worktree = wt;
      pkt.branch = `sprint/wip-keep/${pkt.id}`;
    });
    fs.writeFileSync(recordPath, JSON.stringify(rec, null, 2) + "\n");

    const sweep = await runCli(["cleanup", "--all-sprints", "--dir", store]);
    assert.equal(sweep.code, 0, JSON.stringify(sweep));
    assert.ok(sweep.out.skipped >= 1, JSON.stringify(sweep.out));
    for (const status of statuses) {
      const wt = path.join(wbRoot, rec.packets[statuses.indexOf(status)].id);
      assert.equal(fs.existsSync(path.join(wt, "wip.txt")), true, `${status} worktree must survive cleanup --all-sprints`);
    }
    // Even an explicit cleanup of the record must keep failed/blocked packet WIP.
    const direct = await runCli(["cleanup", "--id", "wip-keep", "--dir", store]);
    assert.equal(direct.code, 0, JSON.stringify(direct));
    assert.equal(direct.out.removed, 0, JSON.stringify(direct.out));
    for (const status of statuses) {
      const wt = path.join(wbRoot, rec.packets[statuses.indexOf(status)].id);
      assert.equal(fs.existsSync(path.join(wt, "wip.txt")), true, `${status} worktree must survive explicit cleanup`);
      assert.equal(fs.readFileSync(path.join(wt, "wip.txt"), "utf8"), `recoverable ${status}\n`);
    }
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
  }
});
