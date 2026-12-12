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

const { reclaimDecision, forceRedoIds, offerQueuedCards, nextBacklogRound } = await import(BACKLOG);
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

// ── 4. G14: multi-round advancement (tide-redispatch-safety 1.4) ────────────
// 取证：notes/2026-12-12-g14-needs-chain-only-refuses.md —— jobseeker 1.1 done
// 后 1.2/1.3 永远 queued、波次直接关；settle 之后没有任何再取/再 offer 路径。
// 修法 = 主循环多轮：每轮 settle 后对 queued 卡按 needs 再取一次。

test("1.4 nextBacklogRound: 有产出且仍有 offer 才继续，drained/max_rounds/no_output 收尾", () => {
  // 正常推进：本轮派了卡，needs 链还有下一环 → 继续
  assert.equal(nextBacklogRound({ round: 1, maxRounds: 10, dispatched: 2, offers: 1 }), "continue");
  // 无卡可派（wave 跑干净，或 needs 链断在 blocked）→ 收尾
  assert.equal(nextBacklogRound({ round: 1, maxRounds: 10, dispatched: 2, offers: 0 }), "drained");
  // 轮次预算用尽：剩下的 offer 留着，下一次 run 再派（不静默丢弃）
  assert.equal(nextBacklogRound({ round: 10, maxRounds: 10, dispatched: 2, offers: 3 }), "max_rounds");
  // 有 offer 但本轮一张都没派（预算拒绝）→ 不在同一堵墙上空转
  assert.equal(nextBacklogRound({ round: 1, maxRounds: 10, dispatched: 0, offers: 2 }), "no_output");
  // 默认 maxRounds=10：第 9 轮可继续，第 10 轮必须收尾
  assert.equal(nextBacklogRound({ round: 9, dispatched: 1, offers: 1 }), "continue");
  assert.equal(nextBacklogRound({ round: 10, dispatched: 1, offers: 1 }), "max_rounds");
  // 最后一轮恰好跑干净：按 drained 收尾（不是「轮次用尽」）
  assert.equal(nextBacklogRound({ round: 1, maxRounds: 1, dispatched: 1, offers: 0 }), "drained");
});

test("1.4 offerQueuedCards: 真 sqlite needs 链逐环推进，done 前置天然满足", () => {
  freshDb("promotion");
  const w = ledger.createWave({ capacity: 3, fleetId: "f-promotion" });
  seedTask({ taskId: "bl-c--1.1", waveId: w.waveId });
  seedTask({ taskId: "bl-c--1.2", waveId: w.waveId, needs: ["bl-c--1.1"] });
  seedTask({ taskId: "bl-c--1.3", waveId: w.waveId, needs: ["bl-c--1.2"] });

  const sweep = () => offerQueuedCards({ waveId: w.waveId, listTaskLedger: ledger.listTaskLedger, offerTask: ledger.offerTask });

  const first = sweep();
  assert.equal(first.attempted, 3, "一轮 sweep = 对该 wave 的每一张 queued 卡各试一次");
  assert.deepEqual(first.offered, ["bl-c--1.1"], "只有无依赖的 1.1 可 offer");
  assert.deepEqual(first.pending.map((p) => p.taskId), ["bl-c--1.2", "bl-c--1.3"], "needs 未满足的保持 queued 并如实报 pending");

  // 1.1 走完（gate pass → done）：done 是事实，后续 sweep 不碰它
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-c--1.1", s, { reason: "gate_pass" });
  const doneRow = ledger.getTask("bl-c--1.1");

  const second = sweep();
  assert.equal(second.attempted, 2, "1.1 已不是 queued，不会被再次试探");
  assert.deepEqual(second.offered, ["bl-c--1.2"], "done 前置满足 → 1.2 转 offered");
  assert.deepEqual(second.pending.map((p) => p.taskId), ["bl-c--1.3"]);

  // 1.2 也 settle 成 done，下一环同样被推出
  ledger.offerTask("bl-c--1.2"); // 已是 offered，幂等
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-c--1.2", s, { reason: "gate_pass" });
  const third = sweep();
  assert.deepEqual(third.offered, ["bl-c--1.3"], "1.3 必须被下一轮 sweep 推出，而不是等下一次整波重派");

  const doneAfter = ledger.getTask("bl-c--1.1");
  assert.equal(doneAfter.status, "done");
  assert.equal(doneAfter.createdAt, doneRow.createdAt, "推进只 offer queued，不在 done 行上写任何东西");

  // 没有 queued 了 → 0 次尝试（主循环据此 drained 收尾）
  const fourth = sweep();
  assert.equal(fourth.attempted, 0);
  assert.deepEqual(fourth.offered, []);
});

test("1.4 轮次语义：同一 wave 一条 run 能把 1.1 → 1.2 → 1.3 推完（settle 由台账操作模拟）", () => {
  // 本 lane 不烧模型回合：用台账转移模拟「dispatch 后 gate pass」，主循环的
  // 决策函数与推进函数都是生产实现（nextBacklogRound / offerQueuedCards）。
  freshDb("rounds");
  const w = ledger.createWave({ capacity: 3, fleetId: "f-rounds" });
  seedTask({ taskId: "bl-r--1.1", waveId: w.waveId });
  seedTask({ taskId: "bl-r--1.2", waveId: w.waveId, needs: ["bl-r--1.1"] });
  seedTask({ taskId: "bl-r--1.3", waveId: w.waveId, needs: ["bl-r--1.2"] });
  ledger.offerTask("bl-r--1.1"); // reclaim+register 对无依赖卡即 offer

  const maxRounds = 10;
  const decisions = [];
  let dispatched = 0;
  let rounds = 0;
  for (let round = 1; round <= maxRounds; round += 1) {
    rounds = round;
    const offers = ledger.listTaskOffers(w.waveId);
    if (offers.length === 0) {
      decisions.push(nextBacklogRound({ round, maxRounds, dispatched: 0, offers: 0 }));
      break;
    }
    // 模拟本轮 dispatch：每张 offered 卡走完 claim → running → gate pass → done
    for (const t of offers) {
      for (const s of ["leased", "running", "done"]) ledger.taskTransitionById(t.taskId, s, { reason: "gate_pass" });
    }
    dispatched += offers.length;
    offerQueuedCards({ waveId: w.waveId, listTaskLedger: ledger.listTaskLedger, offerTask: ledger.offerTask });
    const left = ledger.listTaskOffers(w.waveId).length;
    const d = nextBacklogRound({ round, maxRounds, dispatched: offers.length, offers: left });
    decisions.push(d);
    if (d !== "continue") break;
  }
  assert.deepEqual(decisions, ["continue", "continue", "drained"], "每轮 settle 后推进下一环，链走完即 drained");
  assert.equal(dispatched, 3, "一条命令派完全部三卡");
  assert.equal(rounds, 3, "三卡 needs 链 = 三轮");
  for (const id of ["bl-r--1.1", "bl-r--1.2", "bl-r--1.3"]) {
    assert.equal(ledger.getTask(id).status, "done", `${id} 应 done`);
  }
});

function makeChainFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(tmpRoot, "chain-repo-"));
  const git = (args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git(["init", "-q", "."]);
  git(["config", "user.email", "fixture@example.com"]);
  git(["config", "user.name", "fixture"]);
  const cd = path.join(dir, "openspec", "changes", "chain");
  fs.mkdirSync(cd, { recursive: true });
  fs.writeFileSync(path.join(cd, "proposal.md"), "# Proposal: chain\n\n## Why\n\nFixture.\n");
  fs.writeFileSync(path.join(cd, "tasks.md"), "# Tasks\n\n- [ ] 1.1 one\n- [ ] 1.2 two\n- [ ] 1.3 three\n");
  const planTask = (id, needs = []) => [
    `  - id: "${id}"`,
    "    kind: implement",
    "    role: tide-implementer",
    "    change: chain",
    "    files:",
    "      - scripts/x.mjs",
    ...(needs.length > 0 ? ["    needs:", ...needs.map((n) => `      - "${n}"`)] : []),
    "    acceptance:",
    `      - id: ${id.replace(".", "-")}-present`,
    "        kind: file-contains",
    "        target: scripts/x.mjs",
    "        expect: fixture",
    "    cls: codeable",
  ].join("\n");
  fs.writeFileSync(
    path.join(cd, "tasks.yaml"),
    `tasks:\n${planTask("1.1")}\n${planTask("1.2", ["1.1"])}\n${planTask("1.3", ["1.2"])}\n`,
  );
  fs.mkdirSync(path.join(dir, "scripts"), { recursive: true });
  fs.writeFileSync(path.join(dir, "scripts", "x.mjs"), "// fixture\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "fixture"]);
  return dir;
}

function runChainBacklog(repo, db) {
  // --limit 0：只走台账/offer/收尾，不烧模型回合——多轮循环的收尾判据照跑。
  const r = spawnSync(
    process.execPath,
    [BACKLOG, "--changes", "chain", "--repo", repo, "--cwd", repo, "--db", db, "--limit", "0", "--max-rounds", "10", "--no-role", "--allow-in-flight"],
    { cwd: REPO, encoding: "utf8", timeout: 120_000 },
  );
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

test("1.4 真 CLI：done 前置 + queued 依赖，单次 run（--limit 0）后 1.2 转 offered，done 卡不复位", () => {
  const repo = makeChainFixtureRepo();
  const db = path.join(path.dirname(repo), "chain-tide.db");

  // 首派：1.1 无依赖 → offered；1.2/1.3 needs 未满足 → queued（登记后不再被取）
  const first = runChainBacklog(repo, db);
  assert.ok(first.out.includes("bl-chain--1.1"), `首派生成卡: ${first.out.slice(-500)}`);
  ledger.configureWaveLedgerDb(db);
  const t11 = ledger.getTask("bl-chain--1.1");
  assert.equal(t11.status, "offered");
  assert.equal(ledger.getTask("bl-chain--1.2").status, "queued", "needs 未满足，登记后停在 queued");
  assert.equal(ledger.getTask("bl-chain--1.3").status, "queued");
  const waveId = t11.waveId;

  // 1.1 走完 gate pass → done（生产里由上一轮 dispatch 的 settle 完成）
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-chain--1.1", s, { reason: "gate_pass" });
  const doneBefore = ledger.getTask("bl-chain--1.1");
  const eventsBefore = ledger.listTaskEvents("bl-chain--1.1").length;

  // 单次 run：done 卡跳过（G13），queued 的 1.2 因 done 前置满足转 offered（G14 的取数面）
  const second = runChainBacklog(repo, db);
  assert.match(second.out, /已 done——跳过重派/, `done 卡要打印跳过说明: ${second.out.slice(-600)}`);
  assert.match(second.out, /rounds: 1\/10/, `多轮循环必须报告轮次: ${second.out.slice(-600)}`);

  const doneAfter = ledger.getTask("bl-chain--1.1");
  assert.equal(doneAfter.status, "done", "G13: done 卡被单次 run 复位");
  assert.equal(doneAfter.createdAt, doneBefore.createdAt, "done 卡不得 delete+re-register");
  assert.equal(doneAfter.waveId, waveId, "done 卡留在原 wave");
  assert.equal(ledger.listTaskEvents("bl-chain--1.1").length, eventsBefore, "done 卡不应新增事件");

  assert.equal(ledger.getTask("bl-chain--1.2").status, "offered", "done 的前置满足后 1.2 必须转 offered");
  assert.equal(ledger.getTask("bl-chain--1.3").status, "queued", "1.2 还没 done，1.3 继续等（needs 不是摆设）");

  // 1.2 也 done 后，再一次 run 把 1.3 推出——needs 链逐环推进，且每轮都不碰已 done 的卡
  ledger.offerTask("bl-chain--1.2");
  for (const s of ["leased", "running", "done"]) ledger.taskTransitionById("bl-chain--1.2", s, { reason: "gate_pass" });
  runChainBacklog(repo, db);
  assert.equal(ledger.getTask("bl-chain--1.3").status, "offered", "1.3 必须被推出");
  assert.equal(ledger.getTask("bl-chain--1.1").status, "done", "多轮推进不得回写 done 卡");
  assert.equal(ledger.getTask("bl-chain--1.2").status, "done");
});

test("1.4 静态判据：settle 之后再取路径存在（offerTask 接回 / 重新 listTaskOffers / 轮次收尾）", () => {
  const src = fs.readFileSync(BACKLOG, "utf8");
  const anchor = src.indexOf("await dispatchTask(");
  assert.ok(anchor > 0, "找不到生产 dispatchTask 调用——静态判据的锚点失效，先修测试");
  const afterSettle = src.slice(anchor);
  // G14 的形态：settle 之后的代码段里 offerTask 出现次数必须 > 0（旧实现是 0）
  assert.ok((afterSettle.match(/\bofferTask\b/g) ?? []).length > 0, "settle 后再取路径缺失：offerTask 出现 0 次（G14 回归）");
  assert.match(afterSettle, /offerQueuedCards\(\{[^}]*\bofferTask\b/, "settle 之后必须把 offerTask 接进推进（offerQueuedCards）");
  assert.ok(afterSettle.includes("listTaskOffers("), "settle 之后必须重新读 offers（再取），不能只靠开跑前的快照");
  assert.ok(afterSettle.includes("nextBacklogRound("), "轮次收尾判据必须走 nextBacklogRound");
  const loopAt = src.indexOf("for (let round = 1; round <= maxRounds; round += 1)");
  assert.ok(loopAt > 0 && loopAt < anchor, "主循环必须是多轮结构（dispatchTask 在循环体内）");
  assert.ok(src.includes('arg("max-rounds", "10")'), "--max-rounds 默认 10 未接线");
  assert.ok(src.includes("--max-rounds"), "usage 未登记 --max-rounds");
});
