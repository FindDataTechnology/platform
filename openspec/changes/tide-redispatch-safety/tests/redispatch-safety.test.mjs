// tide-redispatch-safety — 重派不得复位 done 卡（G13）+ 单卡 requeue（G9）
//
// Three evidence layers, all against the REAL code (no re-typed copies):
//   1. the pure reclaim policy (three-state fixture, table-driven);
//   2. `requeueTask` on a real temp ledger (blocked / cancelled / orphan claim /
//      done refusal / needs-satisfaction by a done prerequisite);
//   3. the real CLI, three times on one fixture repo — a re-dispatch run whose
//      `done` card must keep its row+wave, and a `--force-redo` run that must
//      re-register it with a `task.forced_redo` event. `--limit 0` stops the run
//      after the ledger write, so no model turn is spent: the reclaim path under
//      test is exactly the production one.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, "../../../..");
const LEDGER = path.join(REPO, "lib", "wave-ledger.js");
const BACKLOG = path.join(REPO, "scripts", "tide-run-backlog.mjs");
const TIDE = path.join(REPO, "scripts", "tide.mjs");

const { reclaimDecision, forceRedoIds } = await import(BACKLOG);
const ledger = await import(LEDGER);

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "redispatch-safety-"));
process.on("exit", () => fs.rmSync(tmpRoot, { recursive: true, force: true }));

function freshDb(name) {
  const dir = fs.mkdtempSync(path.join(tmpRoot, `${name}-`));
  const file = path.join(dir, "tide.db");
  ledger.configureWaveLedgerDb(file);
  return { file, dir };
}

function seedTask({ taskId, waveId, needs = [], changeId = "fixture" }) {
  return ledger.createTask({
    taskId,
    waveId,
    changeId,
    repo: tmpRoot,
    baseSha: "0".repeat(40),
    branch: "tide/test",
    fileWhitelist: ["lib/x.js"],
    acceptance: [{ id: "ticks", kind: "file-contains", target: "openspec/changes/fixture/tasks.md", expect: "- [x]" }],
    needs,
    card: { schema: "run-card/1" },
  });
}

// ── 1. the policy itself (three-state fixture, no DB) ───────────────────────

test("1.1 reclaimDecision: done stays done, blocked/queued reclaim, force-redo overrides", () => {
  // 三卡 fixture：done / blocked / queued(offered 同类——都不是 done)
  assert.equal(reclaimDecision({ status: "done" }), "skip_done", "done 默认跳过——这是 G13 的存在理由");
  assert.equal(reclaimDecision({ status: "blocked" }), "reclaim", "blocked 保持现行为（等价 requeue）");
  assert.equal(reclaimDecision({ status: "queued" }), "reclaim");
  assert.equal(reclaimDecision({ status: "cancelled" }), "reclaim");
  assert.equal(reclaimDecision({ status: "failed" }), "reclaim");
  // 没有旧行 = 首次派发
  assert.equal(reclaimDecision({ status: null }), "register");
  // 显式覆盖：只有操作员点名的 done 卡才重跑，且留下单独的动作名
  assert.equal(reclaimDecision({ status: "done", forced: true }), "force_redo");
  // --force-redo 落在非 done 卡上不制造多余事件，回落到普通 reclaim
  assert.equal(reclaimDecision({ status: "blocked", forced: true }), "reclaim");
});

test("1.1 forceRedoIds: repeatable, deduped, never swallows the next flag", () => {
  assert.deepEqual(forceRedoIds([]), []);
  assert.deepEqual(forceRedoIds(["--force-redo", "bl-a"]), ["bl-a"]);
  assert.deepEqual(
    forceRedoIds(["--force-redo", "bl-a", "--limit", "0", "--force-redo", "bl-b", "--force-redo", "bl-a"]),
    ["bl-a", "bl-b"],
  );
  assert.deepEqual(forceRedoIds(["--force-redo=bl-c"]), ["bl-c"]);
  // 无值/下一个是 flag：丢弃，绝不让 --json 变成 taskId
  assert.deepEqual(forceRedoIds(["--force-redo", "--json"]), []);
});

// ── 2. requeueTask on a real ledger ─────────────────────────────────────────

test("1.2 requeue blocked → ready, same wave, claim-free, audited", () => {
  freshDb("requeue-blocked");
  const w = ledger.createWave({ capacity: 3, fleetId: "f-req-blocked" });
  seedTask({ taskId: "bl-fixture", waveId: w.waveId });
  ledger.offerTask("bl-fixture");
  ledger.taskTransitionById("bl-fixture", "blocked", { reason: "verifier_fail" });

  const r = ledger.requeueTask("bl-fixture", { reason: "operator_says_fixable" });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.from, "blocked");
  assert.equal(r.to, "ready");
  assert.equal(r.waveId, w.waveId, "保同 wave——不新建波次、不换行");

  const task = ledger.getTask("bl-fixture");
  assert.equal(task.status, "ready");
  assert.equal(task.waveId, w.waveId, "同一行原位复活");
  assert.equal(task.attempt, 0, "attempt 计数不被 requeue 重置/递增");
  const kinds = ledger.listTaskEvents("bl-fixture").map((e) => e.kind);
  assert.ok(kinds.includes("task.requeue"), `缺 task.requeue 事件: ${kinds.join(",")}`);
  const ev = ledger.listTaskEvents("bl-fixture").find((e) => e.kind === "task.requeue");
  assert.equal(ev.detail.from, "blocked");
  assert.equal(ev.detail.to, "ready");
  assert.equal(ev.detail.reason, "operator_says_fixable");
});

test("1.2 requeue cancelled → ready and cleans the orphan claim (terminal task ∧ active claim)", () => {
  const { file } = freshDb("requeue-orphan");
  const w = ledger.createWave({ capacity: 3, fleetId: "f-req-orphan" });
  seedTask({ taskId: "bl-orphan", waveId: w.waveId });
  ledger.offerTask("bl-orphan");

  // The real 2026-12-12 recovery shape: the task reached `cancelled`, then an
  // interrupted recovery left a claim ACTIVE on it. `cancelTask` closes claims
  // itself, so the orphan is planted directly — that is what a kill -9 leaves.
  return ledger.cancelTask("bl-orphan", { executorStop: async () => ({ ok: true }) }).then((cancelled) => {
    assert.equal(cancelled.ok, true);
    const Database = require("better-sqlite3");
    const db = new Database(file);
    db.prepare(`INSERT INTO task_claims (task_id, attempt, agent, role, status, started_at, lease_expires_at)
      VALUES (?, 0, 'ghost-agent', 'worker', 'active', ?, ?)`).run("bl-orphan", Date.now(), Date.now() + 60_000);
    const orphanId = db.prepare("SELECT id FROM task_claims WHERE task_id = ? AND status = 'active'").get("bl-orphan").id;
    db.close();

    const r = ledger.requeueTask("bl-orphan", { reason: "nightly_recovery" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.from, "cancelled");
    assert.equal(r.to, "ready");
    assert.equal(r.claimCleaned, true, "孤儿 claim 必须被识别并清理");
    assert.deepEqual(r.claimIds, [orphanId]);

    const kinds = ledger.listTaskEvents("bl-orphan").map((e) => e.kind);
    assert.ok(kinds.includes("task.claim_orphan_cleaned"), `孤儿清理要有自己的事件名: ${kinds.join(",")}`);
    assert.equal(ledger.getTask("bl-orphan").status, "ready");

    // The cleanup must be real, not just reported: offer + claim can proceed
    // again (requeue leaves the card `ready`, waiting for the next offer).
    assert.equal(ledger.offerTask("bl-orphan").ok, true, "ready 卡应可重新 offer");
    const claim = ledger.claimTask("bl-orphan", { agent: "recovered-worker" });
    assert.equal(claim.ok, true, `清理后应能重新 claim: ${JSON.stringify(claim)}`);
  });
});

test("1.2 requeue refuses done / missing (never a silent state flip)", () => {
  freshDb("requeue-refuse");
  const w = ledger.createWave({ capacity: 3, fleetId: "f-req-refuse" });
  seedTask({ taskId: "bl-done", waveId: w.waveId });
  ledger.offerTask("bl-done");
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-done", s, { reason: "fixture" });

  const done = ledger.requeueTask("bl-done");
  assert.equal(done.ok, false);
  assert.equal(done.code, "not_requeuable");
  assert.equal(ledger.getTask("bl-done").status, "done", "拒绝必须是 no-op：done 仍是 done");

  const missing = ledger.requeueTask("bl-never-existed");
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "not_found");
});

test("1.1 needs chain: a done prerequisite survives the reclaim and its dependent is offerable", () => {
  freshDb("needs-chain");
  const w = ledger.createWave({ capacity: 3, fleetId: "f-needs" });
  seedTask({ taskId: "bl-c--1.1", waveId: w.waveId });
  seedTask({ taskId: "bl-c--1.2", waveId: w.waveId, needs: ["bl-c--1.1"] });

  // 对照组：前置未 done 时，依赖卡不可 offer（needs 不是摆设）
  const early = ledger.offerTask("bl-c--1.2");
  assert.equal(early.ok, false);
  assert.equal(early.code, "needs_pending");

  // 前置走完 gate pass（done）——重派逻辑对 done 卡不 delete，所以这条事实还在
  ledger.offerTask("bl-c--1.1");
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-c--1.1", s, { reason: "gate_pass" });

  const offered = ledger.offerTask("bl-c--1.2");
  assert.equal(offered.ok, true, `done 的前置天然满足: ${JSON.stringify(offered)}`);
  assert.equal(ledger.getTask("bl-c--1.1").status, "done", "前置卡不被重派逻辑复位");
});

// ── 3. the real CLI: three-state fixture through the production reclaim loop ─

function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "repo-"));
  const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git(["init", "-q", "."]);
  git(["config", "user.email", "fixture@example.com"]);
  git(["config", "user.name", "fixture"]);
  for (const change of ["alpha", "beta", "gamma"]) {
    const cd = path.join(dir, "openspec", "changes", change);
    fs.mkdirSync(path.join(cd, "specs", "demo"), { recursive: true });
    fs.writeFileSync(path.join(cd, "proposal.md"), `# Proposal: ${change}\n\n## Why\n\nFixture.\n\n## What Changes\n\n- Do the thing in scripts/x.mjs.\n`);
    fs.writeFileSync(path.join(cd, "tasks.md"), `# Tasks: ${change}\n\n- [ ] 1.1 Do the thing in scripts/x.mjs — **verify**: it works\n`);
    fs.writeFileSync(path.join(cd, "specs", "demo", "spec.md"), `## ADDED Requirements\n\n### Requirement: ${change} Demo\n\n#### Scenario: Runs\n\n- **WHEN** invoked\n- **THEN** ok\n`);
  }
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts", "x.mjs"), "// fixture\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "fixture"]);
  return dir;
}

function runBacklog(repo, db, extra = []) {
  // --limit 0: write the ledger, dispatch ZERO turns. The reclaim loop under
  // test runs exactly as production; only the model round is elided.
  const r = spawnSync(
    process.execPath,
    [BACKLOG, "--changes", "alpha,beta,gamma", "--repo", repo, "--cwd", repo, "--db", db, "--limit", "0", "--no-role", "--allow-in-flight", ...extra],
    { cwd: REPO, encoding: "utf8", timeout: 120_000 },
  );
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

test("1.1 真派发：done 卡在重派中保持 done，blocked/queued 重跑；--force-redo 才重跑 done", () => {
  const repo = makeFixtureRepo();
  const db = path.join(path.dirname(repo), "cli-tide.db");

  const first = runBacklog(repo, db);
  assert.ok(first.out.includes("bl-alpha"), `首派生成卡: ${first.out.slice(-400)}`);

  // 三态 fixture：alpha=done, beta=blocked, gamma 保持 queued/offered
  ledger.configureWaveLedgerDb(db);
  ledger.offerTask("bl-alpha");
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-alpha", s, { reason: "gate_pass" });
  ledger.taskTransitionById("bl-beta", "blocked", { reason: "verifier_fail" });
  const doneBefore = ledger.getTask("bl-alpha");
  const doneEvents = ledger.listTaskEvents("bl-alpha").length;
  const betaBefore = ledger.getTask("bl-beta");
  const gammaBefore = ledger.getTask("bl-gamma");

  // 重派（同一批 change，同一个 db）
  const second = runBacklog(repo, db);
  assert.match(second.out, /已 done——跳过重派/, `必须打印跳过说明: ${second.out.slice(-600)}`);

  const doneAfter = ledger.getTask("bl-alpha");
  assert.equal(doneAfter.status, "done", "G13: done 卡被重派复位了");
  assert.equal(doneAfter.waveId, doneBefore.waveId, "done 卡必须留在原 wave");
  assert.equal(doneAfter.createdAt, doneBefore.createdAt, "done 卡不得被 delete+re-register");
  assert.equal(ledger.listTaskEvents("bl-alpha").length, doneEvents, "done 卡不应新增事件（含 forced_redo）");

  const betaAfter = ledger.getTask("bl-beta");
  const gammaAfter = ledger.getTask("bl-gamma");
  for (const [id, before, after] of [["bl-beta", betaBefore, betaAfter], ["bl-gamma", gammaBefore, gammaAfter]]) {
    assert.equal(after.status, "offered", `${id} 应被重跑（重注册后 offered）`);
    assert.notEqual(after.createdAt, before.createdAt, `${id} 应重新注册（新行）`);
    assert.equal(after.attempt, 0, `${id} 重跑从 attempt 0 开始`);
  }

  // --force-redo：只有显式点名，done 卡才重跑，且留痕；拼错的 id 必须被点名
  const third = runBacklog(repo, db, ["--force-redo", "bl-alpha", "--force-redo", "bl-alph"]);
  assert.match(third.out, /--force-redo 覆盖 1 张已 done 的卡/);
  assert.match(third.out, /未命中本批任何卡/, `拼错的 --force-redo 不能静默: ${third.out.slice(-500)}`);
  assert.match(third.out, /bl-alph/, "警告里要点到那个拼错的 id");
  const forced = ledger.getTask("bl-alpha");
  assert.equal(forced.status, "offered", "--force-redo 后 done 卡回到可派状态");
  assert.notEqual(forced.createdAt, doneBefore.createdAt);
  const forcedEvent = ledger.listTaskEvents("bl-alpha").find((e) => e.kind === "task.forced_redo");
  assert.ok(forcedEvent, "必须记 task.forced_redo 事件");
  assert.equal(forcedEvent.detail.previousStatus, "done");
});

test("1.2 真 CLI：tide requeue 把 blocked 卡原位复活（exit 0），done 卡拒绝（exit 1）", () => {
  const repo = makeFixtureRepo();
  const db = path.join(path.dirname(repo), "cli-requeue.db");
  runBacklog(repo, db);
  ledger.configureWaveLedgerDb(db);
  ledger.taskTransitionById("bl-gamma", "blocked", { reason: "verifier_fail" });
  ledger.offerTask("bl-alpha");
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-alpha", s, { reason: "gate_pass" });

  const ok = spawnSync(process.execPath, [TIDE, "requeue", "bl-gamma", "--db", db, "--reason", "cli_fixture"], { cwd: REPO, encoding: "utf8" });
  assert.equal(ok.status, 0, `requeue 应成功: ${ok.stdout}${ok.stderr}`);
  assert.equal(ledger.getTask("bl-gamma").status, "ready");

  const refused = spawnSync(process.execPath, [TIDE, "requeue", "bl-alpha", "--db", db], { cwd: REPO, encoding: "utf8" });
  assert.equal(refused.status, 1, `done 必须拒绝: ${refused.stdout}${refused.stderr}`);
  assert.match(`${refused.stdout}${refused.stderr}`, /not_requeuable|requeue only revives/);
  assert.equal(ledger.getTask("bl-alpha").status, "done", "拒绝后 done 不变");
});
