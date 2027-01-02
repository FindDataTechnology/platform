import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  deliveryBranchForTask,
  prepareGitDeliveryWorkspace,
  deliverGitWorkspaceChanges,
  wrapSessionForGitDelivery,
  integrateGitDelivery,
  gitDeliveryConfig,
} from "../lib/facet-work-git-delivery.js";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@local",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@local",
  GIT_TERMINAL_PROMPT: "0",
};

function git(cwd, args, env = {}) {
  return execFileSync("git", args, { cwd, encoding: "utf8", env: { ...GIT_ENV, ...env }, stdio: ["ignore", "pipe", "pipe"] });
}

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "facet-git-delivery-"));
}

function setupOrigin() {
  const root = tempRoot();
  const origin = path.join(root, "origin.git");
  const seed = path.join(root, "seed");
  git(root, ["init", "--bare", "--initial-branch=main", origin]);
  fs.mkdirSync(seed, { recursive: true });
  git(seed, ["init", "--initial-branch=main"]);
  git(seed, ["remote", "add", "origin", origin]);
  fs.writeFileSync(path.join(seed, "README.md"), "seed\n");
  git(seed, ["add", "-A"]);
  git(seed, ["commit", "-m", "seed"]);
  git(seed, ["push", "origin", "main"]);
  return { root, origin };
}

function cloneFrom(origin, dir) {
  git(path.dirname(dir), ["clone", origin, dir]);
  return dir;
}

test("deliveryBranchForTask sanitizes ids and honors prefix", () => {
  assert.equal(deliveryBranchForTask("goal:g one/r1"), "facet-work/goal-g-one-r1");
  assert.equal(deliveryBranchForTask("task.1", { prefix: "team/" }), "team/task.1");
  assert.throws(() => deliveryBranchForTask("  ..  "), (err) => err.code === "TASK_ID_REQUIRED");
});

test("node prepare + wrap session + push, central fetch + merge", async () => {
  const { root, origin } = setupOrigin();
  const nodeDir = cloneFrom(origin, path.join(root, "node"));
  const centralDir = cloneFrom(origin, path.join(root, "central"));
  const env = {
    FACET_WORK_GIT_DELIVERY: "1",
    FACET_WORK_GIT_REMOTE: "origin",
    FACET_WORK_GIT_BASE_REF: "main",
  };
  const prepared = prepareGitDeliveryWorkspace({ cwd: nodeDir, env });
  assert.equal(prepared.ok, true);
  assert.ok(prepared.baseSha);
  // Dirty changes from a previous run are discarded before the task starts.
  fs.writeFileSync(path.join(nodeDir, "stale.txt"), "stale\n");
  assert.equal(prepareGitDeliveryWorkspace({ cwd: nodeDir, env }).ok, true);
  assert.equal(fs.existsSync(path.join(nodeDir, "stale.txt")), false);

  const opened = {
    session: {
      async turn() {
        fs.writeFileSync(path.join(nodeDir, "impl.txt"), "from-node\n");
        return { text: "done", stopReason: "end_turn" };
      },
      async stop() {},
    },
  };
  const wrapped = wrapSessionForGitDelivery({ opened, cwd: nodeDir, taskId: "task:one", nodeId: "win-xinru2", env });
  const result = await wrapped.session.turn("do it", {});
  assert.equal(result.stopReason, "end_turn");
  assert.equal(result.facts.delivery.ok, true);
  assert.equal(result.facts.delivery.delivered, true);
  assert.equal(result.facts.delivery.branch, "facet-work/task-one");
  assert.deepEqual(result.facts.delivery.files, ["impl.txt"]);
  assert.equal(result.evidence.delivery.branch, "facet-work/task-one");
  // The delivery branch exists on the shared origin.
  const refs = git(origin, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
  assert.match(refs, /facet-work\/task-one/);

  const integrated = integrateGitDelivery({
    repoRoot: centralDir,
    taskId: "task:one",
    remoteUrl: origin,
    env,
  });
  assert.equal(integrated.ok, true);
  assert.equal(integrated.integrated, true);
  assert.equal(integrated.alreadyIntegrated, false);
  assert.equal(fs.readFileSync(path.join(centralDir, "impl.txt"), "utf8"), "from-node\n");
  assert.ok(integrated.mergeSha);
  // 合并提交的 diff-tree 是空的，files 必须按「相对第一父」给出来（2026-12-31 实测回 []）。
  assert.deepEqual(integrated.files, ["impl.txt"]);
  // Integrated base is published back to the shared origin for the next round.
  assert.equal(git(origin, ["show", "main:impl.txt"]).trim(), "from-node");
  // Idempotent second call sees the delivery commit already merged.
  const again = integrateGitDelivery({ repoRoot: centralDir, taskId: "task:one", remoteUrl: origin, env });
  assert.equal(again.ok, true);
  assert.equal(again.integrated, true);
  assert.equal(again.alreadyIntegrated, true);
});

test("wrap session fails the turn when delivery cannot be pushed", async () => {
  const { root, origin } = setupOrigin();
  const nodeDir = cloneFrom(origin, path.join(root, "node-bad"));
  const env = { FACET_WORK_GIT_DELIVERY: "1", FACET_WORK_GIT_REMOTE: "origin", FACET_WORK_GIT_BASE_REF: "main" };
  assert.equal(prepareGitDeliveryWorkspace({ cwd: nodeDir, env }).ok, true);
  // Break the remote so git push fails after the turn.
  git(nodeDir, ["remote", "set-url", "origin", path.join(root, "missing.git")]);
  const opened = {
    session: {
      async turn() {
        fs.writeFileSync(path.join(nodeDir, "impl.txt"), "cannot-push\n");
        return { text: "done", stopReason: "end_turn" };
      },
      async stop() {},
    },
  };
  const wrapped = wrapSessionForGitDelivery({ opened, cwd: nodeDir, taskId: "task-two", nodeId: "win-xinru3", env });
  const result = await wrapped.session.turn("do it", {});
  assert.equal(result.stopReason, "error");
  assert.match(result.error, /git delivery failed/);
  assert.equal(result.facts.delivery.ok, false);
  assert.ok(["GIT_PUSH_FAILED", "GIT_PREPARE_FAILED"].includes(result.facts.delivery.code));
});

test("integrateGitDelivery reports missing branch and dirty worktree safely", () => {
  const { root, origin } = setupOrigin();
  const centralDir = cloneFrom(origin, path.join(root, "central-dirty"));
  const env = { FACET_WORK_GIT_DELIVERY: "1", FACET_WORK_GIT_BRANCH_PREFIX: "facet-work/" };
  const missing = integrateGitDelivery({ repoRoot: centralDir, taskId: "no-such-task", remoteUrl: origin, env });
  assert.equal(missing.ok, true);
  assert.equal(missing.integrated, false);
  assert.equal(missing.reason, "branch_not_found");

  const nodeDir = cloneFrom(origin, path.join(root, "node-dirty"));
  assert.equal(prepareGitDeliveryWorkspace({ cwd: nodeDir, env: { ...env, FACET_WORK_GIT_REMOTE: "origin" } }).ok, true);
  fs.writeFileSync(path.join(nodeDir, "new.txt"), "new\n");
  const delivered = deliverGitWorkspaceChanges({ cwd: nodeDir, taskId: "t-dirty", nodeId: "n", env: { ...env, FACET_WORK_GIT_REMOTE: "origin" } });
  assert.equal(delivered.ok, true);
  fs.writeFileSync(path.join(centralDir, "local-uncommitted.txt"), "dirty\n");
  const dirty = integrateGitDelivery({ repoRoot: centralDir, taskId: "t-dirty", remoteUrl: origin, env });
  assert.equal(dirty.ok, false);
  assert.equal(dirty.code, "INTEGRATION_WORKTREE_DIRTY");
});

test("gitDeliveryConfig parses env flags and defaults", () => {
  const off = gitDeliveryConfig({});
  assert.equal(off.enabled, false);
  const on = gitDeliveryConfig({ FACET_WORK_GIT_DELIVERY: "true", FACET_WORK_GIT_REMOTE: "upstream", FACET_WORK_GIT_BASE_REF: "develop", FACET_WORK_GIT_BRANCH_PREFIX: "fleet/", FACET_WORK_GIT_RESET: "0" });
  assert.equal(on.enabled, true);
  assert.equal(on.remote, "upstream");
  assert.equal(on.baseRef, "develop");
  assert.equal(on.branchPrefix, "fleet/");
  assert.equal(on.reset, false);
});

test("wrap session delivers an agent-made commit and excludes harness session bookkeeping", async () => {
  const { root, origin } = setupOrigin();
  const nodeDir = cloneFrom(origin, path.join(root, "node-agent-commit"));
  const env = { FACET_WORK_GIT_DELIVERY: "1", FACET_WORK_GIT_REMOTE: "origin", FACET_WORK_GIT_BASE_REF: "main" };
  const prepared = prepareGitDeliveryWorkspace({ cwd: nodeDir, env });
  assert.equal(prepared.ok, true);
  // Simulate the harness's own session file left untracked.
  fs.writeFileSync(path.join(nodeDir, ".facet-acp-sessions.json"), "{}\n");
  const opened = {
    session: {
      async turn() {
        fs.writeFileSync(path.join(nodeDir, "agent.txt"), "agent made and committed\n");
        git(nodeDir, ["add", "agent.txt"]);
        git(nodeDir, ["commit", "-m", "feat: agent commit"]);
        return { text: "done", stopReason: "end_turn" };
      },
      async stop() {},
    },
  };
  const wrapped = wrapSessionForGitDelivery({ opened, cwd: nodeDir, taskId: "task-agent-commit", nodeId: "win-xinru2", env, baseSha: prepared.baseSha });
  const result = await wrapped.session.turn("do it", {});
  assert.equal(result.stopReason, "end_turn");
  assert.equal(result.facts.delivery.ok, true);
  assert.equal(result.facts.delivery.delivered, true);
  assert.equal(result.facts.delivery.commit, "existing_head");
  assert.deepEqual(result.facts.delivery.files, ["agent.txt"]);
  assert.equal(git(origin, ["show", "facet-work/task-agent-commit:agent.txt"]).trim(), "agent made and committed");
  // Session bookkeeping never reaches the delivery branch.
  assert.throws(() => git(origin, ["show", "facet-work/task-agent-commit:.facet-acp-sessions.json"]));
  // Preserved workspace local file and clean state check
  assert.equal(fs.existsSync(path.join(nodeDir, ".facet-acp-sessions.json")), true);
});

test("integrateGitDelivery fast-forwards a stale central clone to origin base before merging", () => {
  const { root, origin } = setupOrigin();
  const nodeDir = cloneFrom(origin, path.join(root, "node-behind"));
  const centralDir = cloneFrom(origin, path.join(root, "central-behind"));
  const otherDir = cloneFrom(origin, path.join(root, "other-behind"));
  const env = { FACET_WORK_GIT_DELIVERY: "1", FACET_WORK_GIT_REMOTE: "origin", FACET_WORK_GIT_BASE_REF: "main" };
  // Someone else advances origin/main after the central clone was made.
  fs.writeFileSync(path.join(otherDir, "other.txt"), "other\n");
  git(otherDir, ["add", "-A"]);
  git(otherDir, ["commit", "-m", "other work"]);
  git(otherDir, ["push", "origin", "main"]);
  // Node prepares from the moved origin and delivers its own branch.
  assert.equal(prepareGitDeliveryWorkspace({ cwd: nodeDir, env }).ok, true);
  const delivered = deliverGitWorkspaceChanges({ cwd: nodeDir, taskId: "task-behind", nodeId: "n", env: { ...env, FACET_WORK_GIT_REMOTE: "origin" }, baseSha: git(nodeDir, ["rev-parse", "HEAD"]).trim() });
  assert.equal(delivered.ok, true);
  fs.writeFileSync(path.join(nodeDir, "impl.txt"), "from-node\n");
  const delivered2 = deliverGitWorkspaceChanges({ cwd: nodeDir, taskId: "task-behind", nodeId: "n", env: { ...env, FACET_WORK_GIT_REMOTE: "origin" }, baseSha: git(nodeDir, ["rev-parse", "HEAD"]).trim() });
  assert.equal(delivered2.ok, true);
  // Central is still at the old seed commit: it must fast-forward to origin/main first.
  assert.notEqual(git(centralDir, ["rev-parse", "HEAD"]).trim(), git(origin, ["rev-parse", "main"]).trim());
  const res = integrateGitDelivery({ repoRoot: centralDir, taskId: "task-behind", remoteUrl: origin, env });
  assert.equal(res.ok, true);
  assert.equal(res.integrated, true);
  assert.ok(res.baseFastForwardedFrom, "expected a fast-forward of the stale central clone");
  assert.deepEqual(res.files, ["impl.txt"]);
  assert.equal(fs.readFileSync(path.join(centralDir, "other.txt"), "utf8"), "other\n");
  assert.equal(git(origin, ["show", "main:impl.txt"]).trim(), "from-node");
  assert.equal(git(origin, ["show", "main:other.txt"]).trim(), "other");
});

test("integrateGitDelivery refuses a diverged canonical repo", () => {
  const { root, origin } = setupOrigin();
  const nodeDir = cloneFrom(origin, path.join(root, "node-div"));
  const centralDir = cloneFrom(origin, path.join(root, "central-div"));
  const env = { FACET_WORK_GIT_DELIVERY: "1", FACET_WORK_GIT_REMOTE: "origin", FACET_WORK_GIT_BASE_REF: "main" };
  assert.equal(prepareGitDeliveryWorkspace({ cwd: nodeDir, env }).ok, true);
  fs.writeFileSync(path.join(nodeDir, "impl.txt"), "x\n");
  git(nodeDir, ["add", "-A"]);
  git(nodeDir, ["commit", "-m", "node change"]);
  const delivered = deliverGitWorkspaceChanges({ cwd: nodeDir, taskId: "task-div", nodeId: "n", env: { ...env, FACET_WORK_GIT_REMOTE: "origin" }, baseSha: git(nodeDir, ["rev-parse", "HEAD~1"]).trim() });
  assert.equal(delivered.ok, true);
  // Central commits locally AND origin/main moves on independently:真分叉。
  fs.writeFileSync(path.join(centralDir, "local.txt"), "local\n");
  git(centralDir, ["add", "-A"]);
  git(centralDir, ["commit", "-m", "local diverge"]);
  const otherDir = cloneFrom(origin, path.join(root, "other-div"));
  fs.writeFileSync(path.join(otherDir, "other.txt"), "other\n");
  git(otherDir, ["add", "-A"]);
  git(otherDir, ["commit", "-m", "origin moved"]);
  git(otherDir, ["push", "origin", "main"]);
  const res = integrateGitDelivery({ repoRoot: centralDir, taskId: "task-div", remoteUrl: origin, env });
  assert.equal(res.ok, false);
  assert.equal(res.code, "DELIVERY_BASE_DIVERGED");
});

test("domain scope gate refuses out-of-domain files before merging and accepts in-scope deliveries", () => {
  const { root, origin } = setupOrigin();
  const nodeDir = cloneFrom(origin, path.join(root, "node-scope"));
  const centralDir = cloneFrom(origin, path.join(root, "central-scope"));
  const env = {
    FACET_WORK_GIT_DELIVERY: "1",
    FACET_WORK_GIT_REMOTE: "origin",
    FACET_WORK_GIT_BASE_REF: "main",
  };
  const prepare = prepareGitDeliveryWorkspace({ cwd: nodeDir, env });
  assert.equal(prepare.ok, true);

  // Touch one owned file and one file outside the domain's globs.
  fs.mkdirSync(path.join(nodeDir, "packages", "facet-kernel", "src"), { recursive: true });
  fs.writeFileSync(path.join(nodeDir, "packages", "facet-kernel", "src", "work.js"), "// owned\n");
  fs.writeFileSync(path.join(nodeDir, "README.md"), "changed by mistake\n");
  const delivered = deliverGitWorkspaceChanges({ cwd: nodeDir, taskId: "task-scope", nodeId: "n", env, baseSha: prepare.baseSha });
  assert.equal(delivered.ok, true);

  const beforeHead = git(centralDir, ["rev-parse", "HEAD"]).trim();
  const refused = integrateGitDelivery({
    repoRoot: centralDir,
    taskId: "task-scope",
    remoteUrl: origin,
    env,
    domainId: "kernel",
    scopePaths: ["packages/facet-kernel/**"],
  });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, "DOMAIN_SCOPE_VIOLATION");
  assert.equal(refused.domainId, "kernel");
  assert.deepEqual(refused.outside, ["README.md"]);
  assert.equal(git(centralDir, ["rev-parse", "HEAD"]).trim(), beforeHead, "refused merge leaves HEAD untouched");
  assert.equal(fs.existsSync(path.join(centralDir, "packages", "facet-kernel", "src", "work.js")), false);

  // A second delivery that stays inside the domain globs integrates normally.
  const prepare2 = prepareGitDeliveryWorkspace({ cwd: nodeDir, env });
  assert.equal(prepare2.ok, true);
  fs.mkdirSync(path.join(nodeDir, "packages", "facet-kernel", "src"), { recursive: true });
  fs.writeFileSync(path.join(nodeDir, "packages", "facet-kernel", "src", "work.js"), "// owned and clean\n");
  const delivered2 = deliverGitWorkspaceChanges({ cwd: nodeDir, taskId: "task-scope-ok", nodeId: "n", env, baseSha: prepare2.baseSha });
  assert.equal(delivered2.ok, true);
  const integrated = integrateGitDelivery({
    repoRoot: centralDir,
    taskId: "task-scope-ok",
    remoteUrl: origin,
    env,
    domainId: "kernel",
    scopePaths: ["packages/facet-kernel/**"],
  });
  assert.equal(integrated.ok, true);
  assert.equal(integrated.integrated, true);
  assert.equal(integrated.domainId, "kernel");
  assert.deepEqual(integrated.files, ["packages/facet-kernel/src/work.js"]);
});
