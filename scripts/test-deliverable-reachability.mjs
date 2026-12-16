// tide-deliverable-must-be-reachable 1.1 判据（criterion-must-fire-on-real-data）：
// 用真实 git 仓库做红绿对拍——幽灵交付（detached/临时 worktree 的脏文件，
// collector 明确拒收 detached HEAD）必须被拒；正常 lane 分支脏文件（collector
// 会替 worker 落 commit）必须仍 observed；已提交到 ref 的文件 detachable 也算可达。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  reachableRefNames,
  worktreeHeadRef,
  checkDeliverableReachability,
  enforceDeliverableReachability,
  deliveryCommitInBase,
  whitelistedDeliveryFiles,
  deliveryInBaseVerdict,
  findOrphanNumberedOffers,
} from "./tide-run-backlog.mjs";

function git(cwd, ...args) {
  return String(execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }) ?? "");
}

function makeRepo() {
  const root = mkdtempSync(path.join(tmpdir(), "deliverable-reach-"));
  git(root, "init", "-q");
  git(root, "config", "user.email", "tide@local.test");
  git(root, "config", "user.name", "tide-test");
  writeFileSync(path.join(root, "README.md"), "seed\n");
  git(root, "add", "README.md");
  git(root, "commit", "-q", "-m", "seed");
  return root;
}

function writeGhost(root, name = "segment-worker.js") {
  mkdirSync(path.join(root, "lib"), { recursive: true });
  writeFileSync(path.join(root, "lib", name), "module.exports = 1;\n");
  return `lib/${name}`;
}

test("负例：临时/detached worktree 幽灵交付——只写脏文件、HEAD 未挂任何持久 ref → 拒绝 observed 并点名文件", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    // detached HEAD = 临时 worktree 的真实形态；commitDelivery 在这里拒收。
    git(root, "checkout", "-q", "--detach", "HEAD");
    assert.equal(worktreeHeadRef({ cwd: root }), null, "detached HEAD MUST 无 symbolic-ref");
    const claimed = [writeGhost(root)];

    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha });
    assert.equal(reach.attached, false);
    assert.equal(reach.unknown, false, "detached 的 exit 1 不是读失败");
    assert.deepEqual(reach.unreachable, claimed);
    assert.deepEqual(reach.reachable, []);

    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 };
    const judged = enforceDeliverableReachability(obs, reach);
    assert.equal(judged.observed, false, "幽灵交付 MUST NOT 判 observed");
    assert.equal(judged.reason, "deliverable_unreachable");
    assert.deepEqual(judged.unreachableFiles, claimed, "判词里必须点名找不到的文件");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例：正常 lane 分支的脏文件——HEAD 挂在 drive/* ref，collector 会落盘 → 仍 observed", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "drive/demo-1-1");
    assert.equal(worktreeHeadRef({ cwd: root }), "refs/heads/drive/demo-1-1");
    const refs = reachableRefNames({ cwd: root, baseSha });
    assert.ok(refs.includes("refs/heads/drive/demo-1-1"), "lane 分支必须算可达 ref");

    // worker 只写脏文件、不 commit（tide-worker-commit-discipline 的正常形态）
    const claimed = [writeGhost(root)];
    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha });
    assert.equal(reach.attached, true);
    assert.deepEqual(reach.unreachable, [], "挂在 lane ref 上的脏文件不算幽灵");
    assert.deepEqual(reach.reachable, claimed);

    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 };
    const judged = enforceDeliverableReachability(obs, reach);
    assert.equal(judged.observed, true);
    assert.equal(judged.reason, "deliverable_observed", "既有判定逐字节不变");
    assert.equal(judged, obs, "无幽灵文件时原观察原样返回（不改对象）");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例：detached worktree 但文件已在 lane ref 的 tree 里 → 仍 observed（cat-file 命中）", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "drive/demo-1-2");
    const claimed = [writeGhost(root)];
    git(root, "add", claimed[0]);
    git(root, "commit", "-q", "-m", "deliver");
    // 切回 detached（临时 worktree 形态），但字节已在 drive ref 上。
    git(root, "checkout", "-q", "--detach", "HEAD");
    assert.equal(worktreeHeadRef({ cwd: root }), null);

    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha });
    assert.equal(reach.attached, false);
    assert.deepEqual(reach.unreachable, [], "字节在可达 ref tree 里，detached 也不算幽灵");
    assert.deepEqual(reach.reachable, claimed);

    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 1 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("不回归：有提交但文件在白名单外——函数不碰，判定逐字节一致", () => {
  const obs = { observed: true, reason: "deliverable_observed", files: [], commits: 2, anyFiles: ["notes/x.md"] };
  const judged = enforceDeliverableReachability(obs, { reachable: [], unreachable: [], refs: [] });
  assert.deepEqual(judged, obs);
  assert.equal(judged.commits, 2);
});

test("负例：混合场景——一部分文件可达、一部分幽灵，仍拒 observed 并只点名幽灵", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    // 一个文件已提交在 master ref 上；另一个只在 detached 脏区。
    mkdirSync(path.join(root, "lib"), { recursive: true });
    writeFileSync(path.join(root, "lib", "committed.js"), "// committed\n");
    git(root, "add", "lib/committed.js");
    git(root, "commit", "-q", "-m", "deliver committed");
    // 切到 detached：字节已在 master ref tree 里，但新写的 ghost 不在任何 ref。
    git(root, "checkout", "-q", "--detach", "HEAD");
    writeFileSync(path.join(root, "lib", "ghost.js"), "// ghost\n");

    const reach = checkDeliverableReachability({
      cwd: root,
      files: ["lib/committed.js", "lib/ghost.js"],
      baseSha,
    });
    assert.deepEqual(reach.reachable, ["lib/committed.js"]);
    assert.deepEqual(reach.unreachable, ["lib/ghost.js"]);

    const judged = enforceDeliverableReachability(
      { observed: true, reason: "deliverable_observed", files: ["lib/committed.js", "lib/ghost.js"], commits: 1 },
      reach,
    );
    assert.equal(judged.observed, false);
    assert.deepEqual(judged.unreachableFiles, ["lib/ghost.js"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("防御：observed 非 true 或 reachability 为空时，原样返回（unknown 不折叠成 fail）", () => {
  const obs = { observed: null, reason: "base_unreadable", files: [], commits: null };
  assert.equal(enforceDeliverableReachability(obs, { unreachable: ["x"] }), obs);
  const obs2 = { observed: false, reason: "no_deliverable", files: [], commits: 0 };
  assert.equal(enforceDeliverableReachability(obs2, { unreachable: ["x"] }), obs2);
  const obs3 = { observed: true, reason: "deliverable_observed", files: ["a"], commits: 1 };
  assert.equal(enforceDeliverableReachability(obs3, null), obs3);
  assert.equal(enforceDeliverableReachability(obs3, { unreachable: [] }), obs3);
});

test("防御：git 读失败（锁竞争/超时）标 unknown，不把读失败折叠成幽灵交付", () => {
  const boom = () => { throw new Error("git read failed"); };
  const reach = checkDeliverableReachability({
    cwd: "/nonexistent/never-opened",
    files: ["lib/ghost.js"],
    baseSha: "deadbeef",
    exec: boom,
  });
  assert.equal(reach.unknown, true, "git 读失败 MUST 标记 unknown");
  const obs = { observed: true, reason: "deliverable_observed", files: ["lib/ghost.js"], commits: 1 };
  assert.equal(enforceDeliverableReachability(obs, reach), obs, "unknown 时原样返回，真交付不被误判为幽灵");
});

test("防御：detached + cat-file 读失败同样不折叠成幽灵", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "--detach", "HEAD");
    const claimed = [writeGhost(root)];
    const selectiveExec = (cmd, args, opts) => {
      if (args.includes("cat-file")) throw new Error("cat-file lock contention");
      return execFileSync(cmd, args, opts);
    };
    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha, exec: selectiveExec });
    assert.equal(reach.unknown, true, "cat-file 读失败 MUST 标记 unknown");
    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("防御：detached + hash-object 读失败（文件在盘上）标 unknown，不把真交付判死", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "--detach", "HEAD");
    // README.md 在 seed ref 的 tree 里有旧 blob，cat-file 会命中；随后工作区
    // hash-object 读失败（锁竞争/超时）是环境抖动，不是「交付不可达」。
    const selectiveExec = (cmd, args, opts) => {
      if (args.includes("hash-object")) throw new Error("hash-object lock contention");
      return execFileSync(cmd, args, opts);
    };
    const reach = checkDeliverableReachability({ cwd: root, files: ["README.md"], baseSha, exec: selectiveExec });
    assert.equal(reach.attached, false);
    assert.equal(reach.unknown, true, "hash-object 读失败 MUST 标记 unknown，不是「全部不可达」");
    const obs = { observed: true, reason: "deliverable_observed", files: ["README.md"], commits: 0 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs, "unknown 时原样返回，环境抖动不判死真交付");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("负例：单文件 hash-object 抖动只豁免该文件，同批次真幽灵仍被点名拒绝", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "--detach", "HEAD");
    // README.md 在 seed ref 有旧 blob、工作区已改 → 走 hash-object；注入让它读失败。
    appendFileSync(path.join(root, "README.md"), "worker edit, hash-object transient failure\n");
    // 另一个文件在任何 ref 上都没有 blob，cat-file 直接 missing → 明确幽灵。
    const ghost = writeGhost(root);
    const claimed = ["README.md", ghost];
    const selectiveExec = (cmd, args, opts) => {
      if (args.includes("hash-object") && args.includes("README.md")) throw new Error("hash-object lock contention");
      return execFileSync(cmd, args, opts);
    };
    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha, exec: selectiveExec });
    assert.equal(reach.unknown, true, "单文件读失败仍标 unknown");
    assert.equal(reach.globalReadOk, true, "全局读成功——不是整面不可判");
    assert.deepEqual(reach.unknownFiles, ["README.md"]);
    assert.deepEqual(reach.unreachable, claimed, "两文件字节都没在 ref 上对上");

    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 };
    const judged = enforceDeliverableReachability(obs, reach);
    assert.equal(judged.observed, false, "抖动文件豁免 ≠ 同批幽灵放行");
    assert.equal(judged.reason, "deliverable_unreachable");
    assert.deepEqual(judged.unreachableFiles, [ghost], "只点名真正不可达的文件");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("负例（review 2.1 must-fix）：detached 临时树修改已存在文件、未提交——旧 blob 在 ref 上不算交付", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "--detach", "HEAD");
    appendFileSync(path.join(root, "README.md"), "worker modification that must survive\n");

    const reach = checkDeliverableReachability({ cwd: root, files: ["README.md"], baseSha });
    assert.equal(reach.attached, false);
    assert.equal(reach.unknown, false);
    assert.deepEqual(reach.reachable, [], "路径存在只证明旧文件在，不证明本次字节可达");
    assert.deepEqual(reach.unreachable, ["README.md"]);

    const obs = { observed: true, reason: "deliverable_observed", files: ["README.md"], commits: 0 };
    const judged = enforceDeliverableReachability(obs, reach);
    assert.equal(judged.observed, false, "改后未提交 MUST NOT 判 observed");
    assert.equal(judged.reason, "deliverable_unreachable");
    assert.deepEqual(judged.unreachableFiles, ["README.md"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例（同 must-fix 对照）：detached，但改后的字节已提交进 lane ref → 内容相等才判可达", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "drive/demo-1-3");
    appendFileSync(path.join(root, "README.md"), "delivered edit\n");
    git(root, "commit", "-q", "-am", "deliver edit");
    git(root, "checkout", "-q", "--detach", "HEAD");

    const reach = checkDeliverableReachability({ cwd: root, files: ["README.md"], baseSha });
    assert.equal(reach.attached, false);
    assert.deepEqual(reach.unreachable, [], "新字节在 lane ref 的 tree 里，detached 也不算幽灵");
    assert.deepEqual(reach.reachable, ["README.md"]);
    const obs = { observed: true, reason: "deliverable_observed", files: ["README.md"], commits: 1 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例：detached 临时树里未跟踪文件，字节与 lane ref 相同 → 可达（diff --quiet 对未跟踪恒报差异）", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    // 第一轮把文件交付到 lane ref；第二轮从 baseSha 开新的临时（detached）树，
    // worker 重写出逐字节相同的内容——文件在临时树里是未跟踪的。
    git(root, "checkout", "-q", "-b", "drive/demo-1-6");
    const claimed = [writeGhost(root)];
    git(root, "add", claimed[0]);
    git(root, "commit", "-q", "-m", "round 1 deliver");
    git(root, "checkout", "-q", "--detach", baseSha);
    writeGhost(root);
    assert.match(git(root, "status", "--porcelain", "-uall"), /^\?\? lib\/segment-worker\.js$/m, "第二轮文件必须是未跟踪");

    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha });
    assert.equal(reach.attached, false);
    assert.deepEqual(reach.unreachable, [], "字节已在 lane ref tree 里，未跟踪也照样可达");
    assert.deepEqual(reach.reachable, claimed);
    assert.equal(enforceDeliverableReachability(
      { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 }, reach,
    ).observed, true, "逐字节相同的重交付 MUST NOT 被误判成幽灵");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例（design D2）：交付字节只在远端跟踪 ref origin/integrate/tide 上——detached 仍判可达", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "drive/demo-remote");
    const claimed = [writeGhost(root)];
    git(root, "add", claimed[0]);
    git(root, "commit", "-q", "-m", "deliver to integration line");
    // 唯一持久 ref 是远端跟踪 ref；本地 lane 分支删掉，模拟 collector 只留集成线。
    git(root, "update-ref", "refs/remotes/origin/integrate/tide", "HEAD");
    git(root, "checkout", "-q", "--detach", baseSha);
    git(root, "branch", "-q", "-D", "drive/demo-remote");
    writeGhost(root); // 第二轮临时树重写出相同字节（未跟踪，同真实交付形态）
    assert.ok(
      reachableRefNames({ cwd: root, baseSha }).includes("refs/remotes/origin/integrate/tide"),
      "集成线远端跟踪 ref MUST 算可达面（design D2）",
    );
    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha });
    assert.equal(reach.attached, false);
    assert.deepEqual(reach.unreachable, [], "集成线 ref 是可达面，不能判幽灵");
    assert.deepEqual(reach.reachable, claimed);
    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("防御（review 2.1 should-fix）：attached lane 树上 symbolic-ref 读失败——标 unknown，不判幽灵", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "drive/demo-1-4");
    const claimed = [writeGhost(root)];
    const selectiveExec = (cmd, args, opts) => {
      if (args.includes("symbolic-ref")) throw new Error("symbolic-ref timeout (transient)");
      return execFileSync(cmd, args, opts);
    };
    const reach = checkDeliverableReachability({ cwd: root, files: claimed, baseSha, exec: selectiveExec });
    assert.equal(reach.headRef, null, "读失败时 headRef 仍未知");
    assert.equal(reach.unknown, true, "symbolic-ref 读失败 MUST 标 unknown");
    const obs = { observed: true, reason: "deliverable_observed", files: claimed, commits: 0 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs, "环境抖动不把 lane 真交付判死");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── spec 第二条 Requirement：无 tasks.yaml 的 legacy 编号孤儿行 ────────────────
// 真实台账形状：legacy change 只有 bl-<cid> 与 --review/--verify 三行，编号行
// bl-<cid>--1.1 是历史残留，runner 永远建不出来；静默过滤 = 每拍重新 offered。
test("负例：legacy 编号孤儿行被点名 skip（理由逐字含 orphan）", () => {
  const built = [
    { taskId: "bl-legacy-change", change: "legacy-change", legacy: true },
    { taskId: "bl-legacy-change--review", change: "legacy-change", legacy: true },
    { taskId: "bl-legacy-change--verify", change: "legacy-change", legacy: true },
  ];
  const offers = [
    { taskId: "bl-legacy-change" },
    { taskId: "bl-legacy-change--review" },
    { taskId: "bl-legacy-change--verify" },
    { taskId: "bl-legacy-change--1.1" },
  ];
  const orphans = findOrphanNumberedOffers({ offers, built });
  assert.deepEqual(orphans, [{
    taskId: "bl-legacy-change--1.1",
    change: "legacy-change",
    reason: "orphan: no tasks.yaml declares numbered cards",
  }]);
});

test("正例：plan change 的编号行不判孤儿（tasks.yaml 收编后恢复可派）", () => {
  const built = [
    { taskId: "bl-planned--1.1", change: "planned", legacy: false },
    { taskId: "bl-planned--2.1", change: "planned", legacy: false },
  ];
  const offers = [{ taskId: "bl-planned--1.1" }, { taskId: "bl-planned--2.1" }];
  assert.deepEqual(findOrphanNumberedOffers({ offers, built }), []);
});

test("正例：跨仓子卡编号行按 change 前缀归属，不误判孤儿", () => {
  const built = [{ taskId: "bl-planned--child-1.1", change: "planned", legacy: false }];
  assert.deepEqual(findOrphanNumberedOffers({
    offers: [{ taskId: "bl-planned--child-1.1" }],
    built,
  }), []);
});

test("防御：非编号字符串/无 change 的杂行不点名（不把 review/verify 判成孤儿）", () => {
  const offers = ["bl-legacy-change--review", "bl-legacy-change--verify", "junk", null, 42];
  assert.deepEqual(findOrphanNumberedOffers({ offers, built: [] }), []);
});

// ── commit-only 幽灵：probeDeliverable 在 commits>0 时即便 files=[] 也判 observed ──
// 白名单外的提交不进 obs.files，旧门只看 files → 空数组直接放行。worker 在 detached
// 临时树提交、HEAD 不挂任何 ref（collector 的 detached_head 分支明确拒收）时，字节
// 随临时树蒸发——与 spec 的「临时树幽灵交付」同一形态，必须同样被拒。
test("负例（commit-only 幽灵）：detached HEAD 提交未挂任何 ref、files=[]——仅凭 commits>0 不得判 observed", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "tmpwork");
    mkdirSync(path.join(root, "lib"), { recursive: true });
    writeFileSync(path.join(root, "lib", "segment-worker.js"), "module.exports = 2;\n");
    git(root, "add", "lib/segment-worker.js");
    git(root, "commit", "-q", "-m", "deliver");
    // detach 后删掉临时分支：这个 commit 不在任何 ref 上。
    git(root, "checkout", "-q", "--detach", "HEAD");
    git(root, "branch", "-q", "-D", "tmpwork");

    const commits = Number(git(root, "rev-list", "--count", `${baseSha}..HEAD`).trim());
    assert.equal(commits, 1);
    // 白名单不含 lib/* → probeDeliverable 的 files=[]，observed 仅由 commits 驱动。
    const reach = checkDeliverableReachability({ cwd: root, files: [], baseSha, commits });
    assert.equal(reach.commitsUnreachable, true, "HEAD 提交不在任何 ref 上 MUST 标不可达");

    const obs = { observed: true, reason: "deliverable_observed", files: [], anyFiles: ["lib/segment-worker.js"], commits };
    const judged = enforceDeliverableReachability(obs, reach);
    assert.equal(judged.observed, false, "commit-only 幽灵 MUST NOT 判 observed");
    assert.equal(judged.reason, "deliverable_unreachable");
    assert.ok(judged.unreachableCommits, "判词点名不可达的 HEAD 提交");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例（commit-only 对照）：detached 但 HEAD 提交仍在 lane ref 上 → 不判幽灵", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "drive/demo-1-5");
    mkdirSync(path.join(root, "lib"), { recursive: true });
    writeFileSync(path.join(root, "lib", "segment-worker.js"), "module.exports = 3;\n");
    git(root, "add", "lib/segment-worker.js");
    git(root, "commit", "-q", "-m", "deliver");
    // 分支保留 → HEAD 提交仍在 lane ref 上，只是 worktree 处于 detached。
    git(root, "checkout", "-q", "--detach", "HEAD");

    const commits = Number(git(root, "rev-list", "--count", `${baseSha}..HEAD`).trim());
    const reach = checkDeliverableReachability({ cwd: root, files: [], baseSha, commits });
    assert.equal(reach.commitsUnreachable, false, "lane ref 含 HEAD 提交 → 可达");
    const obs = { observed: true, reason: "deliverable_observed", files: [], commits };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例（commit-only / design D2）：HEAD 提交只在 origin/integrate/tide 上——不判幽灵", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "tmpwork");
    mkdirSync(path.join(root, "lib"), { recursive: true });
    writeFileSync(path.join(root, "lib", "segment-worker.js"), "module.exports = 4;\n");
    git(root, "add", "lib/segment-worker.js");
    git(root, "commit", "-q", "-m", "deliver to integration line");
    git(root, "update-ref", "refs/remotes/origin/integrate/tide", "HEAD");
    git(root, "checkout", "-q", "--detach", "HEAD");
    git(root, "branch", "-q", "-D", "tmpwork");

    const commits = Number(git(root, "rev-list", "--count", `${baseSha}..HEAD`).trim());
    const reach = checkDeliverableReachability({ cwd: root, files: [], baseSha, commits });
    assert.equal(reach.commitsUnreachable, false, "HEAD 在集成线远端 ref 上 → 提交可达");
    assert.ok(reach.reachableCommits.includes("refs/remotes/origin/integrate/tide"));
    const obs = { observed: true, reason: "deliverable_observed", files: [], commits };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("防御（commit-only）：--contains 读失败标 unknown，不把真交付判死", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    git(root, "checkout", "-q", "-b", "tmpwork");
    writeFileSync(path.join(root, "lib2.js"), "x\n");
    git(root, "add", "lib2.js");
    git(root, "commit", "-q", "-m", "deliver");
    git(root, "checkout", "-q", "--detach", "HEAD");
    git(root, "branch", "-q", "-D", "tmpwork");
    const selectiveExec = (cmd, args, opts) => {
      if (args.includes("--contains")) throw new Error("contains read failed");
      return execFileSync(cmd, args, opts);
    };
    const reach = checkDeliverableReachability({ cwd: root, files: [], baseSha, commits: 1, exec: selectiveExec });
    assert.equal(reach.unknown, true);
    assert.equal(reach.commitsUnreachable, false);
    const obs = { observed: true, reason: "deliverable_observed", files: [], commits: 1 };
    assert.equal(enforceDeliverableReachability(obs, reach), obs);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── base==HEAD：交付 commit 已在基线祖先链，零 diff 不能再报「未交付」────────
// ── 基线已交付回退路径：`deliveryCommitInBase` 命中后 baseObs 被强制改成
// observed:true，这是唯一一条「先信后判」的路径。若它绕过可达性门，临时树回收
// 后的幽灵提交会被洗成 deliverable_observed_in_base，重派循环永不停止。──────
test("负例（基线已交付回退）：base 命中交付提交但 detached 且文件不在任何 ref → 强制 observed 仍被拒", () => {
  const root = makeRepo();
  try {
    const taskId = "bl-demo-change--1.1";
    git(root, "checkout", "-q", "-b", "tmpwork");
    const file = writeGhost(root, "base-delivery.js");
    git(root, "add", file);
    git(root, "commit", "-q", "-m", `tide(${taskId}): demo 交付`);
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    // 临时树回收：detach + 删分支 → 交付字节与提交都不在任何持久 ref 上。
    git(root, "checkout", "-q", "--detach", "HEAD");
    git(root, "branch", "-q", "-D", "tmpwork");

    const landed = deliveryCommitInBase({ cwd: root, taskId, baseSha });
    assert.equal(landed?.sha, baseSha, "base 祖先链里应找到 collector 交付提交");
    const files = whitelistedDeliveryFiles(landed.files, [file]);
    assert.deepEqual(files, [file]);

    const reach = checkDeliverableReachability({ cwd: root, baseSha, files, commits: 1 });
    assert.deepEqual(reach.unreachable, [file], "base 交付字节不在任何 ref → 幽灵");
    const forced = { observed: true, reason: "deliverable_observed", files, commits: 1 };
    const judged = enforceDeliverableReachability(forced, reach);
    assert.equal(judged.observed, false, "base==HEAD 也不能用强制 observed 洗白幽灵交付");
    assert.equal(judged.reason, "deliverable_unreachable");
    assert.ok(judged.unreachableFiles.includes(file), "判词点名找不到的交付文件");
    assert.ok(judged.unreachableFiles.includes("HEAD:commits-not-on-any-ref"), "判词点名不可达的 HEAD 提交");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例（基线已交付回退）：交付提交与字节仍在 lane ref → 回退照旧 observed", () => {
  const root = makeRepo();
  try {
    const taskId = "bl-demo-change--1.2";
    git(root, "checkout", "-q", "-b", "drive/demo-1-2");
    const file = writeGhost(root, "base-delivery-ok.js");
    git(root, "add", file);
    git(root, "commit", "-q", "-m", `tide(${taskId}): demo 交付`);
    const baseSha = git(root, "rev-parse", "HEAD").trim();

    const landed = deliveryCommitInBase({ cwd: root, taskId, baseSha });
    const files = whitelistedDeliveryFiles(landed.files, [file]);
    const forced = { observed: true, reason: "deliverable_observed", files, commits: 1 };
    const reach = checkDeliverableReachability({ cwd: root, baseSha, files, commits: 1 });
    const judged = enforceDeliverableReachability(forced, reach);
    assert.equal(judged, forced, "lane ref 上的真交付逐字节保留原观察");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("负例：基线无本卡交付提交——deliveryCommitInBase 返回 null（不制造已交付假象）", () => {
  const root = makeRepo();
  try {
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    assert.equal(deliveryCommitInBase({ cwd: root, taskId: "bl-x--1.1", baseSha }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例：collector 交付提交已在 base 祖先链——点名提交与文件", () => {
  const root = makeRepo();
  try {
    writeGhost(root);
    git(root, "add", "lib/segment-worker.js");
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): x 交付");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const landed = deliveryCommitInBase({ cwd: root, taskId: "bl-x--1.1", baseSha });
    assert.ok(landed, "基线含本卡交付提交 MUST 被认出");
    assert.equal(landed.sha, baseSha);
    assert.deepEqual(landed.files, ["lib/segment-worker.js"]);
    // 同仓别的卡不能借走这份交付
    assert.equal(deliveryCommitInBase({ cwd: root, taskId: "bl-x--1.2", baseSha }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("正例：同一卡分多笔交付提交——union 全部文件，不漏早前那笔", () => {
  const root = makeRepo();
  try {
    const taskId = "bl-split--1.1";
    const a = writeGhost(root, "part-a.js");
    git(root, "add", a);
    git(root, "commit", "-q", "-m", `tide(${taskId}): 交付前半`);
    const b = writeGhost(root, "part-b.js");
    git(root, "add", b);
    git(root, "commit", "-q", "-m", `tide(${taskId}): 交付后半`);
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const landed = deliveryCommitInBase({ cwd: root, taskId, baseSha });
    assert.ok(landed, "基线里应认出本卡的交付提交");
    assert.equal(landed.sha, baseSha, "仍以最新那笔作为命中点名");
    assert.deepEqual(landed.files, [a, b].sort(), "两笔交付的文件都要算上");
    assert.equal(deliveryCommitInBase({ cwd: root, taskId: "bl-split--1.2", baseSha }), null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 基线已交付路径只数声明过的文件 ─────────────────────────────────────────
// collector 的交付提交夹着前几轮 verify notes；把它们算进「白名单命中」会让
// 续跑提示报 27 个而真交付只有 2 个，还会在 detached 树上让未跟踪的 notes
// 把真代码交付拖成幽灵。用真实形状的样本做红绿对拍。
test("whitelistedDeliveryFiles：只保留白名单内的交付文件", () => {
  const files = [
    "openspec/changes/tide-deliverable-must-be-reachable/notes/verify-1.md",
    "scripts/tide-run-backlog.mjs",
    "openspec/changes/tide-deliverable-must-be-reachable/notes/verify-2.md",
    "scripts/test-deliverable-reachability.mjs",
  ];
  const declared = ["scripts/tide-run-backlog.mjs", "scripts/test-deliverable-reachability.mjs"];
  assert.deepEqual(whitelistedDeliveryFiles(files, declared), [
    "scripts/tide-run-backlog.mjs",
    "scripts/test-deliverable-reachability.mjs",
  ]);
  // 不回归：无白名单声明时原样返回，旧形状不被改判。
  assert.deepEqual(whitelistedDeliveryFiles(files, []), files);
  // 防御：白名单内零命中 → 空数组，不把 notes 冒充交付。
  assert.deepEqual(whitelistedDeliveryFiles(files, ["lib/unrelated.js"]), []);
});

test("真仓库：1.1 交付提交过滤后只剩两个白名单文件（27 → 2）", () => {
  const cwd = path.resolve(new URL("..", import.meta.url).pathname);
  const baseSha = "724a3d73b13959d1db051e8ea84783e952487482";
  const landed = deliveryCommitInBase({
    cwd,
    taskId: "bl-tide-deliverable-must-be-reachable--1.1",
    baseSha,
  });
  assert.ok(landed, "基线里应有 1.1 的 collector 交付提交");
  assert.ok(landed.files.length > 2, `未过滤时应含 verify notes（实得 ${landed.files.length}）`);
  const declared = ["scripts/tide-run-backlog.mjs", "scripts/test-deliverable-reachability.mjs"];
  assert.deepEqual(whitelistedDeliveryFiles(landed.files, declared), declared.slice().sort());
});

// ── 调度面孪生：交付已在基线的卡不烧 worker 回合（23:00 波两轮空转的形态）────
// settle 面的 deliveryCommitInBase 已把零 diff 判成已交付；派发面必须看同一
// 事实，否则每次重派都起一个 worker 去重写已存在的字节（opening_only 空转）。
test("正例：交付提交在白名单内且已在基线祖先链——deliveryInBaseVerdict 判 delivered", () => {
  const root = makeRepo();
  try {
    const declared = ["lib/segment-worker.js"];
    const file = writeGhost(root);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): 交付");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const vet = deliveryInBaseVerdict({ cwd: root, taskId: "bl-x--1.1", changeId: "bl-x", baseSha, fileWhitelist: declared });
    assert.equal(vet.delivered, true);
    assert.equal(vet.sha, baseSha);
    assert.deepEqual(vet.files, declared);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("负例：交付提交之后计划面被改过——同一张卡有新工作，不判 delivered", () => {
  const root = makeRepo();
  try {
    const declared = ["lib/segment-worker.js"];
    const file = writeGhost(root);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): 交付");
    // 交付之后计划被改（同一秒里提交也要判得出——用祖先计数而不是时间戳）。
    mkdirSync(path.join(root, "openspec/changes/bl-x"), { recursive: true });
    writeFileSync(path.join(root, "openspec/changes/bl-x/tasks.yaml"), "tasks: []\n");
    git(root, "add", "openspec/changes/bl-x/tasks.yaml");
    git(root, "commit", "-q", "-m", "计划追加新卡");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const vet = deliveryInBaseVerdict({ cwd: root, taskId: "bl-x--1.1", changeId: "bl-x", baseSha, fileWhitelist: declared });
    assert.equal(vet.delivered, false);
    assert.equal(vet.reason, "change_plan_moved");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("正例：交付之后只有 notes/ 在长——不算计划改动，仍判 delivered", () => {
  const root = makeRepo();
  try {
    const declared = ["lib/segment-worker.js"];
    const file = writeGhost(root);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): 交付");
    mkdirSync(path.join(root, "openspec/changes/bl-x/notes"), { recursive: true });
    writeFileSync(path.join(root, "openspec/changes/bl-x/notes/verify-1.md"), "ok\n");
    git(root, "add", "openspec/changes/bl-x/notes/verify-1.md");
    git(root, "commit", "-q", "-m", "verify note");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const vet = deliveryInBaseVerdict({ cwd: root, taskId: "bl-x--1.1", changeId: "bl-x", baseSha, fileWhitelist: declared });
    assert.equal(vet.delivered, true, "notes 不是计划面，不能把门关死");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("负例：交付提交属于别的卡——不判 delivered（不把别人的交付算成我的）", () => {
  const root = makeRepo();
  try {
    const file = writeGhost(root);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.2): 别的卡交付");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const vet = deliveryInBaseVerdict({ cwd: root, taskId: "bl-x--1.1", baseSha, fileWhitelist: ["lib/segment-worker.js"] });
    assert.equal(vet.delivered, false);
    assert.equal(vet.sha, null);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("负例：交付提交的文件全在白名单外——不判 delivered（notes 不算本卡字节）", () => {
  const root = makeRepo();
  try {
    const file = writeGhost(root, "other.js");
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): 交付");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const vet = deliveryInBaseVerdict({ cwd: root, taskId: "bl-x--1.1", baseSha, fileWhitelist: ["lib/segment-worker.js"] });
    assert.equal(vet.delivered, false);
    assert.deepEqual(vet.files, []);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("负例（幽灵面）：detached 提交未挂任何 ref——字节不在 ref 上，不判 delivered", () => {
  const root = makeRepo();
  try {
    git(root, "checkout", "-q", "--detach", "HEAD");
    const declared = ["lib/segment-worker.js"];
    const file = writeGhost(root);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): 临时树提交");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const vet = deliveryInBaseVerdict({ cwd: root, taskId: "bl-x--1.1", baseSha, fileWhitelist: declared });
    assert.equal(vet.delivered, false, "提交不在任何 ref 上——派发面不得据它跳过真回合");
    assert.equal(vet.sha, baseSha, "命中过交付提交（被可达性门拒）");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("防御：cwd 不可读——deliveryInBaseVerdict 不抛，判 not delivered（失败面回到照旧派发）", () => {
  const vet = deliveryInBaseVerdict({
    cwd: path.join(tmpdir(), "does-not-exist-deliverable-verdict"),
    taskId: "bl-x--1.1",
    baseSha: "HEAD",
    fileWhitelist: ["lib/segment-worker.js"],
  });
  assert.equal(vet.delivered, false);
});

test("防御：缺 cwd 的纯读面函数不触 git——guard 删了会执行 exec", () => {
  let calls = 0;
  const spy = () => {
    calls += 1;
    throw new Error("缺 cwd 时 git 命令不应被执行");
  };
  assert.deepEqual(reachableRefNames({ cwd: null, exec: spy }), []);
  assert.equal(worktreeHeadRef({ cwd: 42, exec: spy }), null);
  assert.equal(calls, 0, "缺 cwd/非字符串 cwd 必须被 guard 挡下，不发起任何 git 读");
});

test("防御：计划面 rev-list 读失败——deliveryInBaseVerdict 判 not delivered 不抛（照旧派发）", () => {
  const root = makeRepo();
  try {
    const declared = ["lib/segment-worker.js"];
    const file = writeGhost(root);
    git(root, "add", file);
    git(root, "commit", "-q", "-m", "tide(bl-x--1.1): 交付");
    const baseSha = git(root, "rev-parse", "HEAD").trim();
    const selectiveExec = (cmd, args, opts) => {
      if (args.includes("rev-list")) throw new Error("rev-list lock contention");
      return execFileSync(cmd, args, opts);
    };
    const vet = deliveryInBaseVerdict({
      cwd: root,
      taskId: "bl-x--1.1",
      changeId: "bl-x",
      baseSha,
      fileWhitelist: declared,
      exec: selectiveExec,
    });
    assert.equal(vet.delivered, false, "计划面读失败 = 不可判，不跳过真回合");
    assert.equal(vet.sha, baseSha, "命中过交付提交（计划面核对失败）");
    assert.equal(vet.reason, undefined, "读失败不是 change_plan_moved——失败面照旧派发");
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// ── 接线：runner 的收敛探针必须真的调用可达性判定（调用点 needle）────────────
// 上面 20 例证明「函数判得对」，但证明不了「runner 真调它」：调用点被删/被挪走时
// 函数用例仍全绿，幽灵交付照样判 observed——验证链没走到判事的那一环。needle 先
// 滤掉注释行再匹配，注释里写出的调用形状不算接线（grep 判据会被注释喂饱）。
test("接线：observed/放宽路径带 ctx.cwd（observed 另带 commits），legacy 孤儿行点名已接线", () => {
  const src = readFileSync(new URL("./tide-run-backlog.mjs", import.meta.url), "utf8");
  const code = src
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
  assert.match(
    code,
    /obs\s*=\s*enforceDeliverableReachability\(obs,\s*reach\)/,
    "observed 路径的 enforce 调用点缺失——幽灵交付重新放行",
  );
  assert.match(
    code,
    /enforceDeliverableReachability\(broadened,\s*reach\)/,
    "放宽路径的 enforce 调用点缺失——fresh 脏文件不再过可达性门",
  );
  // 没有 cwd 的 cat-file 查的是 runner 自己的树，可达性会假命中。
  const cwdPins = code.match(/cwd:\s*ctx\?\.cwd/g) ?? [];
  assert.ok(cwdPins.length >= 2, `两处可达性判定都必须显式带 ctx.cwd（实得 ${cwdPins.length}）`);
  // commit-only 幽灵判定只在 callsite 传了 commits 时生效：漏传时上面 commit-only
  // 四例函数用例仍全绿，生产里 detached 树的 HEAD 提交照样被放行。
  assert.match(
    code,
    /commits:\s*obs\.commits/,
    "observed 路径未把 probe 的 commits 传给可达性判定——commit-only 幽灵重新放行",
  );
  // Verification-chain gap: the two `enforce` calls can stay in place while the
  // `reach` they receive is built from `files: []` — every ghost then reads
  // reachable and all function-level tests remain green. Pin the file wiring.
  const reachCalls = code.match(/checkDeliverableReachability\(\{[\s\S]*?\}\)/g) ?? [];
  assert.ok(
    reachCalls.some((call) => /files:\s*claimed/.test(call) && /commits:\s*obs\.commits/.test(call)),
    "observed 路径 must feed obs.files into checkDeliverableReachability（files:[] 放行全部幽灵）",
  );
  assert.ok(
    reachCalls.some((call) => /files:\s*fresh/.test(call)),
    "放宽路径 must feed fresh 脏文件 into checkDeliverableReachability（files:[] 放行全部幽灵）",
  );
  // spec 第二条 Requirement 的「点名 orphan」：调用点缺失时编号行仍被 ownOffersOf
  // 静默过滤（不派发），但 skip 理由不再进日志，违反 SHALL 点名。
  assert.match(
    code,
    /deliveryCommitInBase\(\{ cwd: ctx\.cwd, taskId: ctx\.task\.taskId, baseSha: ctx\.baseSha \}\)/,
    "基线已交付的调用点缺失——零 diff 继续被报成未交付、每拍重派",
  );
  // 基线已交付路径也要过白名单过滤：否则 verify notes 被算成「白名单命中」，
  // detached 树上未跟踪的 notes 还会把真代码交付拖成幽灵交付。
  assert.match(
    code,
    /const files = whitelistedDeliveryFiles\(landed\.files, declared\)/,
    "基线已交付路径未过滤白名单——verify notes 仍被当成交付文件",
  );
  // 基线回退是唯一「先强制 observed，再判」的路径：它的 enforce/reach 接线一旦
  // 被删，上面的函数级负例仍全绿，而 base==HEAD 的幽灵交付会被回退洗白。
  assert.match(
    code,
    /enforceDeliverableReachability\(baseObs, reach\)/,
    "基线已交付回退路径缺 enforce——强制 observed 未经可达性门",
  );
  assert.ok(
    reachCalls.some((call) => /files,\s*commits:\s*1/.test(call)),
    "基线已交付回退路径未把过滤后的 files 传进 checkDeliverableReachability",
  );
  assert.match(
    code,
    /for \(const row of findOrphanNumberedOffers\(/,
    "legacy 编号孤儿行的点名调用点缺失——skip 不再点名，泵送不可见",
  );
  // 调度面孪生：settle 面认出「基线已交付」后，派发面若不看同一事实，每次重派
  // 仍会烧一个 worker 回合重写已存在的字节（23:00 波 1.1 实测两轮空转）。
  // 调用点、白名单来源、以及 --force-redo 的显式绕过都必须真的接线。
  assert.match(
    code,
    /const inBase = deliveryInBaseVerdict\(\{/,
    "派发前的基线已交付判定缺失——已交付卡继续烧 worker 回合",
  );
  assert.match(
    code,
    /fileWhitelist:\s*row\?\.\[TASK_FIELDS\.fileWhitelist\]/,
    "派发前判定未读台账行的 fileWhitelist——notes 等白名单外文件会被当成交付字节",
  );
  assert.match(
    code,
    /if \(!forceRedo\.has\(task\.taskId\)\)/,
    "--force-redo 的绕过守卫缺失——操作员显式重跑会被跳过判定吞掉",
  );
});
