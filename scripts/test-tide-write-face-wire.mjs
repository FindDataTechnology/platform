// tide-role-write-face-lockdown 2.3：收集器接线的对拍（真 git 仓库，不 mock 文件系统面）。
//
// 这一卡要证明的不是「判定函数存在」（那是 2.1），也不是「台账能改判」（那是 2.2），
// 而是**两段真的接上了**：收集器在轮前/轮后各取一次真快照 → 判定 → fail 的探针
// 原样进台账改判，并且那一轮不提交、不写 pass（否则更晚的 pass 行会把 block 压掉）。
//
// 判据会在真实数据上红一次（负例）：真写一个 `server/*.py` 给 review 轮，判定必须
// fail、文件必须被点名；正常 notes-only 审核必须 pass（不误伤）。
// 读不到 git（非仓目录 / git 不可用）必须 unknown 且**不** blocked——判不了不是判过。
//
// 开关与岗位面同样有负例：implementer / `tide-steward`（merge 占位卡）不判，
// `TIDE_WRITE_FACE_PROBE=off` 不判。
//
// Run: node --test scripts/test-tide-write-face-wire.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// 收集器侧（被接线的四件）：快照读者、轮前→轮后判定、卡级结论、控制台一行。
// `autoRegateRoleOf` / `bundleCoherenceFilesOf` 是接线自己用的两个下游面：
// 岗位判定走前者的解析结果，污染轮不进 bundle 闸靠后者。
import {
  autoRegateRoleOf,
  bundleCoherenceFilesOf,
  judgeRoundWriteFace,
  readWriteFaceSnapshot,
  writeFaceReportLine,
  writeFaceRoundVerdict,
} from "./tide-run-backlog.mjs";
import {
  WRITE_FACE_POLLUTED_EVENT,
  WRITE_FACE_POLLUTED_REASON,
  WRITE_FACE_PROBE_ENV,
  WRITE_FACE_PROBE_REVIEWER,
  writeFaceProbeEnabled,
} from "../server/tide-write-face.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.join(HERE, "tide-run-backlog.mjs");

// 本机 PATH 里的 git 不保证在（沙箱/CI 都可能只有绝对路径）。真跑仍走同一个二进制。
const GIT_BIN = ["/usr/bin/git", "/opt/homebrew/bin/git", "/usr/local/bin/git", "/bin/git"]
  .find((p) => existsSync(p)) ?? "git";

// 本人机器的 ~/.gitconfig 不该决定判据：身份、签名、用户级 ignore 全部隔离。
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
const GIT_ISOLATION = [
  "-c", "user.name=tide-write-face-wire",
  "-c", "user.email=tide-write-face-wire@local",
  "-c", "core.excludesFile=/dev/null",
];

function git(cwd, args) {
  return execFileSync(GIT_BIN, ["-C", cwd, ...GIT_ISOLATION, ...args], {
    encoding: "utf8",
    env: GIT_ENV,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * 收集器的读面吃「可注入 exec」——这里注入的就是真 git（只把二进制钉成绝对路径，
 * 并把临时仓的 ignore/身份隔离重新钉上：读面会洗掉 GIT_*，洗掉之后本机
 * `~/.config/git/ignore` 就会漏进判据）。
 */
function gitExec(cmd, args, opts = {}) {
  if (cmd !== "git") throw new Error(`readWriteFaceSnapshot 只该跑 git，实际要跑：${cmd}`);
  return execFileSync(GIT_BIN, args, { ...opts, env: GIT_ENV, stdio: ["ignore", "pipe", "pipe"] });
}

function makeRepo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-write-face-wire-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, ["init", "-q", "-b", "main"]);
  writeFileSync(path.join(dir, "README.md"), "base\n");
  git(dir, ["add", "README.md"]);
  git(dir, ["commit", "-qm", "base"]);
  return dir;
}

function write(dir, rel, body = "x\n") {
  const abs = path.join(dir, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, body);
  return rel;
}

/** 一轮：紧贴回合前取快照，回合后复读同一 worktree（D2 的取数顺序）。 */
function round(dir, act) {
  const start = readWriteFaceSnapshot(dir, gitExec);
  act();
  const end = readWriteFaceSnapshot(dir, gitExec);
  return { start, end };
}

// ── 负例先说：判据必须在真实数据上红一次 ───────────────────────────────────

test("真 git：review 轮在 notes/ 之外留改动 ⇒ 判负、点名文件、挡住这一轮", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => {
    // F19 的原形：review 岗用 Bash 写了实现与测试。
    write(repo, "server/compat_entry.py", "print('implemented by reviewer')\n");
    write(repo, "server/test_compat.py", "def test_x(): pass\n");
  });

  const verdict = writeFaceRoundVerdict({
    role: "tide-reviewer",
    change: "f19-demo",
    start,
    end,
  });
  assert.equal(verdict.judged, true, "review 岗必须被判");
  assert.equal(verdict.blocked, true, "notes/ 之外的实现改动必须作废这一轮");
  assert.equal(verdict.probe.status, "fail");
  assert.equal(verdict.probe.reasonCode, WRITE_FACE_POLLUTED_REASON);
  assert.deepEqual(verdict.probe.evidence.files.sort(), ["server/compat_entry.py", "server/test_compat.py"]);
  assert.equal(verdict.probe.evidence.headMoved, false);
});

test("真 git：只写 change 的 notes/ ⇒ pass（正常审核不误伤）", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => {
    write(repo, "openspec/changes/f19-demo/notes/review-verdict.md", "- pass\n");
  });

  const verdict = writeFaceRoundVerdict({ role: "verifier", change: "f19-demo", start, end });
  assert.equal(verdict.judged, true, "verify 岗同样在判据面内");
  assert.equal(verdict.blocked, false);
  assert.equal(verdict.probe.status, "pass");
  assert.deepEqual(verdict.probe.evidence.files, []);
  assert.deepEqual(verdict.probe.evidence.notes, ["openspec/changes/f19-demo/notes/review-verdict.md"]);
});

test("真 git：只有运行残渣（node_modules/ / *.log）⇒ pass，残渣单独列出供人分辨", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => {
    write(repo, "node_modules/some-dep/index.js", "module.exports = 1\n");
    write(repo, "debug.log", "noise\n");
  });

  const verdict = writeFaceRoundVerdict({ role: "reviewer", change: "f19-demo", start, end });
  assert.equal(verdict.probe.status, "pass");
  assert.deepEqual(verdict.probe.evidence.files, []);
  assert.deepEqual(verdict.probe.evidence.residue.sort(), ["debug.log", "node_modules/some-dep/index.js"]);
});

test("真 git：轮内自己 commit（HEAD 前移、工作树干净）⇒ 判负", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => {
    write(repo, "server/compat_entry.py", "print('committed by reviewer')\n");
    git(repo, ["add", "server/compat_entry.py"]);
    git(repo, ["commit", "-qm", "reviewer committed"]);
  });

  assert.notEqual(start.head, end.head, "真跑：HEAD 必须真的动过");
  const verdict = writeFaceRoundVerdict({ role: "reviewer", change: "f19-demo", start, end });
  assert.equal(verdict.blocked, true);
  assert.equal(verdict.probe.status, "fail");
  assert.equal(verdict.probe.evidence.headMoved, true);
  assert.match(verdict.probe.reason, /HEAD 动了/);
});

test("真 git：轮前就脏的文件不算这一轮（快照是轮内净值，不是全树脏）", (t) => {
  const repo = makeRepo(t);
  // 同一 run 里前一张 implement 卡的残余：开跑前就在，不在这张 review 卡头上。
  write(repo, "server/pre_existing.py", "left by implementer\n");
  const { start, end } = round(repo, () => {
    write(repo, "openspec/changes/f19-demo/notes/review.md", "- pass\n");
  });

  const verdict = writeFaceRoundVerdict({ role: "reviewer", change: "f19-demo", start, end });
  assert.equal(verdict.probe.status, "pass");
  assert.equal(verdict.probe.evidence.baseline, 1, "基线那一条要被扣掉");
  assert.equal(verdict.probe.evidence.delta, 1);
});

// ── 岗位面与开关：这把尺子只打 review/verify ───────────────────────────────

test("岗位面：implementer / tide-steward（merge 占位卡）不判；review/verify 才判", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => write(repo, "server/x.py", "x\n"));

  for (const role of ["tide-implementer", "implementer", "tide-steward", null]) {
    const v = writeFaceRoundVerdict({ role, change: "f19-demo", start, end });
    assert.equal(v.judged, false, `role=${role} 不得被写面探针判`);
    assert.equal(v.blocked, false);
    assert.equal(v.skipped, "role");
  }
  for (const role of ["tide-reviewer", "reviewer", "review", "tide-verifier", "verifier"]) {
    assert.equal(writeFaceRoundVerdict({ role, change: "f19-demo", start, end }).judged, true, `role=${role} 必须在判据面内`);
  }
});

test("开关：TIDE_WRITE_FACE_PROBE=off ⇒ 不判（回滚不动台账数据）", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => write(repo, "server/x.py", "x\n"));

  assert.equal(writeFaceProbeEnabled({ [WRITE_FACE_PROBE_ENV]: "off" }), false);
  assert.equal(writeFaceProbeEnabled({ [WRITE_FACE_PROBE_ENV]: "OFF" }), false);
  assert.equal(writeFaceProbeEnabled({}), true, "缺省必须开");
  const off = writeFaceRoundVerdict({ enabled: false, role: "tide-reviewer", change: "f19-demo", start, end });
  assert.equal(off.judged, false);
  assert.equal(off.blocked, false);
  assert.equal(off.skipped, "disabled");
});

// ── 接线的下游面：岗位解析与 bundle 闸 ─────────────────────────────────────

test("岗位判定走 autoRegateRoleOf：卡自己的 role 压过 lane（merge 占位卡不被误判）", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => write(repo, "server/x.py", "x\n"));

  // 接线读的是这个解析结果（scripts/tide-run-backlog.mjs:~4859）。merge 占位卡是
  // kind=review 但 role=tide-steward：卡级 role 优先，必须落到「不判」。
  for (const [taskRole, laneRole] of [["tide-steward", "reviewer"], ["steward", "reviewer"], ["tide-implementer", "reviewer"]]) {
    const role = autoRegateRoleOf({ taskRole, laneRole });
    const v = writeFaceRoundVerdict({ role, change: "f19-demo", start, end });
    assert.equal(v.judged, false, `taskRole=${taskRole} 不得被写面探针判（lane 是 reviewer 也不行）`);
  }
  // 卡上没 role 时才回落到 lane——审核 lane 里的卡仍在判据面内。
  const laneOnly = autoRegateRoleOf({ taskRole: null, laneRole: "reviewer" });
  assert.equal(writeFaceRoundVerdict({ role: laneOnly, change: "f19-demo", start, end }).blocked, true);
});

test("fail 不提交：write_face_polluted 那一轮不进 bundle 闸的判据面（白名单不冒充交付）", () => {
  // commitDelivery 被跳过时产出的是 reason=write_face_polluted、files=[]；若
  // bundleCoherenceFilesOf 退回白名单，一张已作废的审核卡会替它烧一轮对拍。
  assert.deepEqual(
    bundleCoherenceFilesOf({ committed: false, reason: "write_face_polluted", files: [], skipped: [] }, ["server/x.py"]),
    [],
  );
  // 对照组：真交付仍按它自己落的文件（不是白名单全集）。
  assert.deepEqual(
    bundleCoherenceFilesOf({ committed: true, reason: "committed", files: ["server/x.py"] }, ["server/x.py", "server/other.py"]),
    ["server/x.py"],
  );
});

// ── 判不了：不许静默成 pass，也不许当成污染 ───────────────────────────────

test("判不了：非 git 目录 ⇒ unknown 且不 blocked（判不了不是判过）", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-write-face-wire-norepo-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const snap = readWriteFaceSnapshot(dir, gitExec);
  assert.deepEqual(snap, { head: null, files: null }, "读不到必须是 null，不能是空数组");

  const verdict = writeFaceRoundVerdict({ role: "tide-reviewer", change: "f19-demo", start: snap, end: snap });
  assert.equal(verdict.judged, true);
  assert.equal(verdict.probe.status, "unknown");
  assert.equal(verdict.probe.ok, null, "unknown 不是 false");
  assert.equal(verdict.blocked, false, "判不了不得作废结论");
});

test("判不了：git 不可用（exec 抛）⇒ head/files 都是 null", () => {
  const boom = () => { throw new Error("spawn git ENOENT"); };
  assert.deepEqual(readWriteFaceSnapshot("/tmp/whatever", boom), { head: null, files: null });
  assert.deepEqual(readWriteFaceSnapshot(null, boom), { head: null, files: null });
});

test("读面洗掉 GIT_*：GIT_DIR 污染会让判据读到别的树", () => {
  const saved = process.env.GIT_DIR;
  process.env.GIT_DIR = "/tmp/poisoned-git-dir";
  try {
    const seen = [];
    const spy = (cmd, _args, opts = {}) => {
      seen.push({ cmd, env: opts.env ?? {} });
      return "";
    };
    const snap = readWriteFaceSnapshot("/tmp/whatever", spy);
    assert.deepEqual(snap, { head: null, files: [] }, "rev-parse 空串 → head null；status 空串 → 无脏文件");
    assert.equal(seen.length, 2);
    assert.ok(seen.every((s) => s.cmd === "git"));
    for (const s of seen) {
      assert.deepEqual(
        Object.keys(s.env).filter((k) => k.startsWith("GIT_")),
        [],
        "每一条 git 调用都必须走洗过的 env",
      );
    }
  } finally {
    if (saved === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = saved;
  }
});

test("judgeRoundWriteFace 与 writeFaceRoundVerdict 同一条判定（薄封装不复制判据）", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => write(repo, "server/x.py", "x\n"));
  const direct = judgeRoundWriteFace({ role: "reviewer", change: "f19-demo", start, end });
  const wrapped = writeFaceRoundVerdict({ role: "reviewer", change: "f19-demo", start, end });
  assert.deepEqual(wrapped.probe, direct);
});

// ── 控制台一行（design D6）：点名文件与 reason 码 ─────────────────────────

test("控制台一行：fail 点名文件与 reason 码；pass/unknown/off 各有各的话", (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => {
    write(repo, "server/a.py", "a\n");
    write(repo, "server/b.py", "b\n");
    write(repo, "server/c.py", "c\n");
    write(repo, "server/d.py", "d\n");
  });
  const verdict = writeFaceRoundVerdict({ role: "reviewer", change: "f19-demo", start, end });
  const line = writeFaceReportLine({ taskId: "bl-f19--3.1", probe: verdict.probe });
  assert.match(line, /^bl-f19--3\.1: ✗ 写面污染/);
  assert.match(line, /role=reviewer/);
  assert.match(line, /4 文件：server\/a\.py, server\/b\.py, server\/c\.py …/);
  assert.match(line, new RegExp(`failed\\(${WRITE_FACE_POLLUTED_REASON}\\)`));

  const passLine = writeFaceReportLine({
    taskId: "t1",
    probe: judgeRoundWriteFace({ role: "reviewer", change: "c", start, end: start }),
  });
  assert.match(passLine, /✓ 写面探针 pass/);

  const unknownLine = writeFaceReportLine({
    taskId: "t2",
    probe: judgeRoundWriteFace({ role: "reviewer", change: "c", start: null, end: null }),
  });
  assert.match(unknownLine, /⚠ 写面探针判不了/);

  assert.match(writeFaceReportLine({ taskId: "t3", probe: null }), /off/);
});

// ── 接线契约：收集器判出的探针原样进 2.2 的改判 ───────────────────────────

test("接线契约：真 git 判出的 fail 探针 → 台账 failed + review_polluted + 更晚 block 行压过 pass", async (t) => {
  const repo = makeRepo(t);
  const { start, end } = round(repo, () => {
    write(repo, "server/compat_entry.py", "print('implemented by reviewer')\n");
  });
  const verdict = writeFaceRoundVerdict({ role: "reviewer", change: "f19-wire", start, end });
  assert.equal(verdict.blocked, true);

  const dbDir = mkdtempSync(path.join(tmpdir(), "tide-write-face-wire-db-"));
  t.after(() => rmSync(dbDir, { recursive: true, force: true }));
  const ledger = await import("../lib/wave-ledger.js");
  ledger.configureWaveLedgerDb(path.join(dbDir, "fleets.db"));

  const wave = ledger.createWave({ capacity: 2 });
  const taskId = "bl-f19-wire--3.1";
  ledger.createTask({
    taskId,
    waveId: wave.waveId,
    changeId: "f19-wire",
    repo,
    baseSha: "deadbeef",
    branch: "tide/f19-wire",
    acceptance: [{ id: "a", text: "review" }],
    kind: "review",
  });
  assert.equal(ledger.offerTask(taskId).ok, true);
  assert.equal(ledger.claimTask(taskId, { agent: "rev-wire", role: "reviewer" }).ok, true);
  assert.equal(ledger.startTask(taskId, { agent: "rev-wire" }).ok, true);
  assert.equal(ledger.settleTask(taskId, { agent: "rev-wire", reason: "ok" }).ok, true);
  assert.equal(ledger.getTask(taskId).status, "ready");

  // 这一轮先落了 pass（autoregate 在未接探针的旧行为里就是这个形态）。
  const pass = ledger.recordReview(wave.waveId, {
    changeId: "f19-wire",
    reviewer: "tide-reviewer",
    verdict: "pass",
    taskId,
  });

  // 收集器接线后做的事：同一个逻辑位置把**收集器判出的那个 probe** 原样交进去。
  const refused = ledger.refuseTaskForWriteFacePollution(taskId, {
    role: "reviewer",
    probe: verdict.probe,
    now: pass.at + 5,
  });
  assert.equal(refused.ok, true, JSON.stringify(refused));
  assert.equal(refused.to, "failed");
  assert.equal(ledger.getTask(taskId).status, "failed");

  const ev = ledger.listTaskEvents(taskId).find((e) => e.kind === WRITE_FACE_POLLUTED_EVENT);
  assert.ok(ev, `改判必须留一条 ${WRITE_FACE_POLLUTED_EVENT}`);
  assert.deepEqual(ev.detail.files, ["server/compat_entry.py"], "事件必须点名污染文件");

  const block = ledger.listReviews(wave.waveId, { changeId: "f19-wire", taskId }).at(-1);
  assert.equal(block.verdict, "block");
  assert.equal(block.reviewer, WRITE_FACE_PROBE_REVIEWER);

  // admit 的读面：跨波按 taskId 只留最新一行——pass 被更晚的 block 压掉。
  const collapsed = ledger.listReviewsAcrossWaves("f19-wire", { taskId });
  assert.equal(collapsed.length, 1);
  assert.equal(collapsed[0].verdict, "block", "pass 若不被压过，作废等于没写");
});

// ── 源码面：三个顺序与一条守门（跑不了整条 wave，就把接线位置钉死）─────────

test("源码接线：快照在 dispatchTask 之前、判定在 commitDelivery 之前、fail 不提交且后段被守住", () => {
  const src = readFileSync(COLLECTOR, "utf8");

  assert.match(src, /from "\.\.\/server\/tide-write-face\.js"/, "收集器必须静态 import 纯判定模块");
  assert.match(
    src,
    /listReviews, refuseTaskForMissingRoleProduct, ROLE_PRODUCT_MISSING,[\s\S]*?refuseTaskForWriteFacePollution,/,
    "台账改判写面必须在 main() 的动态 import 里",
  );

  const startSnap = src.indexOf("const writeFaceStart = writeFaceOn ? readWriteFaceSnapshot(taskCwd) : null;");
  const dispatch = src.indexOf("const outcome = await dispatchTask({");
  const judge = src.indexOf("const writeFace = writeFaceOn");
  const refuse = src.indexOf("refuseTaskForWriteFacePollution(task.taskId, {");
  const deliveryBranch = src.indexOf(": commitDelivery({");
  assert.ok(startSnap > 0, "缺少轮开始快照");
  assert.ok(dispatch > 0, "找不到 dispatchTask 调用");
  assert.ok(refuse > 0, "失败分支必须调改判写面");
  assert.ok(deliveryBranch > 0, "找不到 commitDelivery 调用");

  assert.ok(startSnap < dispatch, "轮开始快照必须在 dispatchTask 之前取（D2：紧贴回合前）");
  assert.ok(judge > dispatch, "判定必须在回合结束后");
  assert.ok(refuse < deliveryBranch, "改判必须在 commitDelivery 之前落（D3：fail 就不提交）");
  assert.match(
    src,
    /writeFaceBlocked[\s\S]{0,200}reason: "write_face_polluted"/,
    "fail 的那一轮必须走「不提交」分支，而不是照常 commitDelivery",
  );

  // 后段守门：污染轮的 auto-regate 必须整段跳过——它会写一条**更晚**的 pass 行，
  // 正好把刚落的 block 行压掉，作废就白做了。
  assert.match(
    src,
    /if \(!writeFaceBlocked && outcome && typeof outcome === "object" && "settled" in outcome\)/,
    "污染轮不得进入 auto-regate / 产物探针段",
  );
});
