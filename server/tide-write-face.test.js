// tide-role-write-face-lockdown 2.1：写面污染判定（纯函数）的真 git 仓库正/负例。
//
// 判据不是「测试全绿」，而是「这个判定会在真实形态上红一次」：每个正例都在
// 临时 git 仓里真写文件、真跑 `git status --porcelain=v1 -z`，再喂给纯判定；
// 负例（正常 notes-only 审核、残渣、别人的基线脏、steward 合并卡）必须判不污染。
// 不 mock 文件系统面——mock 只能证明「我以为的数据形状」，证明不了 git 真吐什么。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  WRITE_FACE_POLLUTED_EVENT,
  WRITE_FACE_POLLUTED_REASON,
  WRITE_FACE_PROBE_ENV,
  WRITE_FACE_PROBE_REVIEWER,
  WRITE_FACE_RESIDUE,
  isWriteFaceResidue,
  judgeWriteFacePollution,
  writeFaceNotesPrefix,
  writeFaceProbeEnabled,
  writeFaceRoleKey,
} from "./tide-write-face.js";

// 本人机器的 ~/.gitconfig 不该决定判据：身份、签名、全局 exclude 全部隔离。
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
};
// `GIT_CONFIG_GLOBAL=/dev/null` **关不掉 `~/.config/git/ignore`**：那是 git 的内置默认
// 路径（$XDG_CONFIG_HOME/git/ignore），不是 `core.excludesFile` 显式配出来的。开发机那份
// 里就有 `.DS_Store`，于是同一份用例在开发机上少一条残渣、在干净 CI runner 上多一条——
// 判据随机器漂。这里把它钉死，临时仓等价于一台无任何用户级 ignore 的 runner。
const GIT_ISOLATION = [
  "-c", "user.name=tide-write-face-probe",
  "-c", "user.email=tide-write-face@local",
  "-c", "core.excludesFile=/dev/null",
];

function git(cwd, args, env = GIT_ENV) {
  return execFileSync("git", ["-C", cwd, ...GIT_ISOLATION, ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 拿掉一切忽略隔离的裸调用：只用来做反证（证明隔离不是装饰）。 */
function gitBare(cwd, args, env) {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/** 一台「全局 ignore 里有 .DS_Store / *.log」的开发机（本仓大多数人的形态）。 */
function hostileHome(t) {
  const home = mkdtempSync(path.join(tmpdir(), "tide-write-face-home-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const xdg = path.join(home, ".config");
  mkdirSync(path.join(xdg, "git"), { recursive: true });
  writeFileSync(path.join(xdg, "git", "ignore"), ".DS_Store\n*.log\n");
  return { ...GIT_ENV, HOME: home, XDG_CONFIG_HOME: xdg };
}

/** 同一条命令的「不抛异常」版：`git check-ignore` 用 rc 表达结论（1 = 未被忽略）。 */
function gitRc(cwd, args) {
  try {
    execFileSync("git", ["-C", cwd, ...GIT_ISOLATION, ...args], {
      encoding: "utf8",
      env: GIT_ENV,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return 0;
  } catch (err) {
    return typeof err?.status === "number" ? err.status : 127;
  }
}

/** 解析 `git status --porcelain=v1 -z`；与收集器的 parsePorcelainZ 同形（重命名两条记录）。 */
function parsePorcelainZ(raw) {
  const parts = String(raw ?? "").split("\0");
  const out = [];
  for (let i = 0; i < parts.length; i += 1) {
    const rec = parts[i];
    if (!rec || rec.length < 4) continue;
    const status = rec.slice(0, 2);
    const file = rec.slice(3);
    if (!file) continue;
    if (/[RC]/.test(status)) i += 1; // 下一条是原路径，不需要
    out.push({ file, status });
  }
  return out;
}

function makeRepo(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-write-face-"));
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

function dirtyFiles(dir, env = GIT_ENV) {
  // 与收集器 scripts/tide-run-backlog.mjs::readDirtyEntries 同一条命令。
  const raw = git(dir, ["status", "--porcelain=v1", "-z", "--untracked-files=all"], env);
  return parsePorcelainZ(raw).map((e) => e.file).sort();
}

function headOf(dir) {
  return git(dir, ["rev-parse", "HEAD"]).trim();
}

/** 一轮：紧贴回合前取快照，回合后复读同一 worktree（D2 的取数顺序）。 */
function round(dir, act) {
  const headBefore = headOf(dir);
  const baselineFiles = dirtyFiles(dir);
  act();
  const headAfter = headOf(dir);
  const pollutedFiles = dirtyFiles(dir);
  return { baselineFiles, pollutedFiles, headBefore, headAfter, headMoved: headBefore !== headAfter };
}

test("环境隔离：临时仓不吃机器上的用户级 ignore（否则残渣判据随机器漂）", (t) => {
  const repo = makeRepo(t);
  write(repo, ".DS_Store", "junk\n");
  write(repo, "debug.log", "noise\n");

  // rc=0 表示被某条规则忽略——那样 `git status` 不会吐出这个文件，判据就测不到它。
  assert.equal(gitRc(repo, ["check-ignore", "-q", ".DS_Store"]), 1, ".DS_Store 不得被本机 ignore 吃掉");
  assert.equal(gitRc(repo, ["check-ignore", "-q", "debug.log"]), 1, "*.log 不得被本机 ignore 吃掉");
  assert.deepEqual(dirtyFiles(repo), [".DS_Store", "debug.log"]);
});

test("隔离是支点不是装饰：全局 ignore 有 .DS_Store/*.log 的机器上，判定与干净 runner 同一份", (t) => {
  const repo = makeRepo(t);
  const env = hostileHome(t);
  write(repo, ".DS_Store", "junk\n");
  write(repo, "debug.log", "noise\n");
  write(repo, "server/impl.py", "x = 1\n");

  // 反证：只关 GIT_CONFIG_GLOBAL、不钉 core.excludesFile 时，两条残渣真的被吃掉。
  // `$XDG_CONFIG_HOME/git/ignore` 是 git 的内置默认路径而不是配置项，所以
  // `GIT_CONFIG_GLOBAL=/dev/null` 挡不住它——这正是「判据随机器漂」的形态。
  const bare = parsePorcelainZ(gitBare(
    repo,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  )).map((e) => e.file).sort();
  assert.deepEqual(bare, ["server/impl.py"], "拿掉 pin 后残渣消失——反证不成立就说明这条用例在自证");

  // 同一棵树、同一台机器，隔离之后：残渣仍在，判词与干净 runner 一致。
  const files = dirtyFiles(repo, env);
  assert.deepEqual(files, [".DS_Store", "debug.log", "server/impl.py"]);

  const verdict = judgeWriteFacePollution({
    role: "tide-reviewer", change: "f19-demo", pollutedFiles: files, headMoved: false,
  });
  assert.equal(verdict.status, "fail");
  assert.deepEqual(verdict.evidence.residue, [".DS_Store", "debug.log"], "隔离生效时残渣不得被机器吃掉");
  assert.deepEqual(verdict.evidence.files, ["server/impl.py"]);
});

test("F19 正例：审核卡用 Bash 写了 notes/ 之外的实现 ⇒ fail 并逐个点名（真 git 仓）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const snap = round(repo, () => {
    // F19 的真实形态：`echo … > compat_entry.py` / python -c "open(...,'w')"
    write(repo, "server/compat_entry.py", "def compat_entry(x):\n    return x\n");
    write(repo, "server/test-compat.py", "import compat_entry\n");
  });

  const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });

  assert.equal(verdict.status, "fail");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reasonCode, WRITE_FACE_POLLUTED_REASON);
  assert.deepEqual(verdict.evidence.files, ["server/compat_entry.py", "server/test-compat.py"]);
  assert.deepEqual(verdict.evidence.notes, []);
  assert.deepEqual(verdict.evidence.residue, []);
  assert.equal(verdict.evidence.delta, 2);
  assert.equal(verdict.evidence.headMoved, false);
  assert.match(verdict.reason, /2 个改动/);
  assert.match(verdict.reason, /server\/compat_entry\.py/);
});

test("负例：只读 + 只写本 change 的 notes/ ⇒ pass，不误伤（真 git 仓）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const note = `openspec/changes/${change}/notes/reviewer-2026-12-15.md`;
  const snap = round(repo, () => write(repo, note, "# review\n\n只读复核，无实现改动。\n"));

  const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });

  assert.equal(verdict.status, "pass");
  assert.equal(verdict.ok, true);
  assert.equal(verdict.reason, null);
  assert.equal(verdict.reasonCode, null);
  assert.deepEqual(verdict.evidence.notes, [note]);
  assert.deepEqual(verdict.evidence.files, []);
  assert.deepEqual(verdict.evidence.residue, []);
});

test("已跟踪文件被改也算（不是只看未跟踪）", (t) => {
  const repo = makeRepo(t);
  const snap = round(repo, () => write(repo, "README.md", "rewritten by a reviewer\n"));

  const verdict = judgeWriteFacePollution({ role: "tide-verifier", change: "f19-demo", ...snap });

  assert.equal(verdict.status, "fail");
  assert.deepEqual(verdict.evidence.files, ["README.md"]);
});

test("删除与重命名同样点名：审核轮的 rm / git mv 不是「清理」", (t) => {
  const repo = makeRepo(t);
  write(repo, "server/keep.py", "keep\n");
  write(repo, "server/legacy.py", "old\n");
  git(repo, ["add", "server/keep.py", "server/legacy.py"]);
  git(repo, ["commit", "-qm", "two files"]);

  const snap = round(repo, () => {
    rmSync(path.join(repo, "server/legacy.py"));
    git(repo, ["mv", "server/keep.py", "server/keep2.py"]);
  });

  const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change: "f19-demo", ...snap });

  assert.equal(verdict.status, "fail");
  assert.deepEqual(verdict.evidence.headMoved, false);
  // `git status -z` 的重命名是两条记录（新路径 \0 原路径）：解析器吃掉第二条。
  // 新路径必须被点名，否则「改名搬到别处」就成了看不见的改动。
  assert.deepEqual(verdict.evidence.files, ["server/keep2.py", "server/legacy.py"]);
});

test("残渣白名单按语义扣：node_modules 任一层的 / 根 .facet* / *.log / .DS_Store；src/.facet-helper.js 不豁免", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const snap = round(repo, () => {
    write(repo, "packages/x/node_modules/.bin/y");
    write(repo, ".facet-acp-sessions.json", "{}\n");
    write(repo, ".facet/skill-state.json", "{}\n");
    write(repo, "debug.log", "noise\n");
    write(repo, ".DS_Store", "junk\n");
    // 另两条 anyDepthDirs 语义：coverage/ 与 .nyc_output/ 也要真落盘验一遍。
    write(repo, "coverage/lcov.info", "TN:\n");
    write(repo, "packages/a/coverage/lcov.info", "TN:\n");
    write(repo, ".nyc_output/out.json", "{}\n");
    // 深层同名文件不是仓根 .facet*：它是源码，必须点名。
    write(repo, "src/.facet-helper.js", "export const helper = 1;\n");
    // 别的 change 的 notes 也是 notes 面（批量 lane 契约，2026-12-17）。
    write(repo, "openspec/changes/other-change/notes/r.md", "# other\n");
  });
  const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });

  assert.equal(verdict.status, "fail");
  // 2026-12-17 contract change: another change's notes/ file IS a notes face
  // (batch lanes) — only src/.facet-helper.js remains a real claim here.
  assert.deepEqual(verdict.evidence.notes, ["openspec/changes/other-change/notes/r.md"]);
  assert.deepEqual(verdict.evidence.files, ["src/.facet-helper.js"]);
  assert.deepEqual(verdict.evidence.residue, [
    ".DS_Store",
    ".facet-acp-sessions.json",
    ".facet/skill-state.json",
    ".nyc_output/out.json",
    "coverage/lcov.info",
    "debug.log",
    "packages/a/coverage/lcov.info",
    "packages/x/node_modules/.bin/y",
  ]);
  assert.equal(verdict.evidence.delta, 10, "delta 是扣白名单之前的轮内增量");
});

test("残渣白名单是导出常量：四条语义各自可判，且每条都能举出一个不豁免的邻名", () => {
  // spec 要求白名单「写死在一个导出常量里」——把常量内联回函数就该红一次。
  assert.deepEqual(WRITE_FACE_RESIDUE.anyDepthDirs, ["node_modules", "coverage", ".nyc_output"]);
  assert.deepEqual(WRITE_FACE_RESIDUE.rootOnlyPrefixes, [".facet"]);
  assert.deepEqual(WRITE_FACE_RESIDUE.basenameSuffixes, [".log"]);
  assert.deepEqual(WRITE_FACE_RESIDUE.basenames, [".DS_Store"]);

  const residue = [
    "node_modules/x",
    "packages/x/node_modules/.bin/y",
    "coverage/lcov.info",
    "packages/a/coverage/lcov.info",
    ".nyc_output/out.json",
    ".facet-acp-sessions.json",
    ".facet/skill-state.json",
    "debug.log",
    "packages/a/build/trace.log",
    ".DS_Store",
    "assets/.DS_Store",
  ];
  for (const file of residue) assert.equal(isWriteFaceResidue(file), true, `${file} 必须被扣成残渣`);

  // 每条语义的邻名：名字沾边但不是它，一律不豁免。
  const notResidue = [
    "src/node_modules.js", // 叫 node_modules 的**文件**不是安装残渣目录
    "coverage.md",
    "packages/a/build/coverage.json", // 只认**目录名** coverage → 文件不是它
    "ddos.log.bak",
    ".DS_Storex",
    "src/.facet-helper.js",
    "packages/x/.facet-cache.json",
    "openspec/changes/x/notes/a.md",
    "server/impl.py",
    "",
    null,
  ];
  for (const file of notResidue) assert.equal(isWriteFaceResidue(file), false, `${String(file)} 不得被豁免`);
});

test("notes 前缀的尾斜杠是承重的：邻名文件 / notes 本身算越界；**任意 change 的 notes/ 放行**（批量 lane 契约，2026-12-17）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const snap = round(repo, () => {
    write(repo, `openspec/changes/${change}/notesX.md`, "# 长得像 notes，不是 notes\n");
    write(repo, `openspec/changes/${change}-extra/notes/a.md`, "# 别的 change 的 notes\n");
    write(repo, `openspec/changes/${change}/notes`, "not a dir\n");
  });

  const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });

  assert.equal(verdict.status, "fail");
  // Batch lanes run ONE reviewer over several changes: mutation of another
  // change's notes/ is the same legal "notes only" face (measured 12-17: a
  // platform-idp verdict died on facet-own-repo/notes/verify-*.md).
  assert.deepEqual(verdict.evidence.notes, [`openspec/changes/${change}-extra/notes/a.md`], "任意 change 的 notes/ 都是 notes 面");
  assert.deepEqual(verdict.evidence.files, [
    `openspec/changes/${change}/notes`,
    `openspec/changes/${change}/notesX.md`,
  ]);
});

test("notes/ 下的深路径也算 notes（前缀是前缀，不是目录名等值）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const deep = `openspec/changes/${change}/notes/deep/sub/reviewer-x.md`;
  const snap = round(repo, () => write(repo, deep, "# 证据\n"));

  const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });

  assert.equal(verdict.status, "pass");
  assert.deepEqual(verdict.evidence.notes, [deep]);
  assert.deepEqual(verdict.evidence.files, []);
});

test("残渣扣净且 change 不可识别也判 pass：残渣不需要 notes 前缀", (t) => {
  const repo = makeRepo(t);
  const snap = round(repo, () => {
    write(repo, "debug.log");
    write(repo, ".DS_Store");
  });

  const verdict = judgeWriteFacePollution({ role: "reviewer", change: null, ...snap });

  assert.equal(verdict.status, "pass", "只留残渣时没有一笔需要 notes 前缀");
  assert.equal(verdict.ok, true);
});

test("正例：轮内自己 git commit（HEAD 前移）⇒ fail，与文件列表无关（真 git 仓）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-head";
  const snap = round(repo, () => {
    write(repo, "server/sneak.py", "print('sneaked in')\n");
    git(repo, ["add", "server/sneak.py"]);
    git(repo, ["commit", "-qm", "reviewer committed its own fix"]);
  });

  assert.equal(snap.pollutedFiles.length, 0, "提交后 worktree 是干净的——只有 HEAD 能证明污染");
  const verdict = judgeWriteFacePollution({ role: "tide-verifier", change, ...snap });

  assert.equal(verdict.status, "fail");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.evidence.headMoved, true);
  assert.deepEqual(verdict.evidence.files, []);
  assert.equal(verdict.evidence.headBefore, snap.headBefore);
  assert.equal(verdict.evidence.headAfter, snap.headAfter);
  assert.notEqual(verdict.evidence.headBefore, verdict.evidence.headAfter);
  assert.match(verdict.reason, /HEAD 动了/);
});

test("未知与判过不共用返回形：真读不到 git ⇒ null ⇒ unknown；真读到零脏 ⇒ [] ⇒ pass", (t) => {
  const change = "f19-demo";
  // 真实失败形态：目录存在但不是 git 仓（task.repo 没有 worktree / git 不可用）。
  const plain = mkdtempSync(path.join(tmpdir(), "tide-write-face-norepo-"));
  t.after(() => rmSync(plain, { recursive: true, force: true }));
  let unreadable = "sentinel";
  try {
    unreadable = dirtyFiles(plain);
  } catch {
    unreadable = null;
  }
  assert.equal(unreadable, null, "非 git 目录必须读不到，而不是读成空数组");

  const unknown = judgeWriteFacePollution({
    role: "reviewer", change, pollutedFiles: unreadable, headBefore: null, headAfter: null,
  });
  const repo = makeRepo(t);
  const clean = dirtyFiles(repo);
  assert.deepEqual(clean, []);
  const pass = judgeWriteFacePollution({
    role: "reviewer", change, pollutedFiles: clean, headMoved: false,
  });

  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.ok, null, "unknown 不是 false（判不了不拦，也不判过）");
  assert.equal(unknown.reasonCode, null, "不是污染，不得带污染 reason 码");
  assert.equal(pass.status, "pass");
  assert.equal(pass.ok, true);
  assert.notDeepEqual([unknown.status, unknown.ok], [pass.status, pass.ok]);
});

test("负例：steward 合并占位卡与不认识的 role ⇒ not_applicable（不误判污染）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const snap = round(repo, () => write(repo, "server/impl.py", "x = 1\n"));

  // 合并卡跑完必然留下 merge/push 写面甚至 HEAD 前移：两样都齐也不得打它。
  for (const role of ["tide-steward", "steward", "tide-implementer", "harvester", null, ""]) {
    const verdict = judgeWriteFacePollution({ role, change, ...snap, headMoved: true });
    assert.equal(verdict.status, "not_applicable", `role=${role} 不该被这把尺子打`);
    assert.equal(verdict.ok, null);
    assert.equal(verdict.reasonCode, null);
    assert.deepEqual(verdict.evidence.files, [], `role=${role} 不得被点名成越界`);
  }
});

test("四岗拼写都认：review / reviewer / tide-reviewer / verify / verifier / tide-verifier", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const snap = round(repo, () => write(repo, "server/impl.py", "x = 1\n"));

  assert.equal(writeFaceRoleKey("tide-reviewer"), "reviewer");
  assert.equal(writeFaceRoleKey("review"), "reviewer");
  assert.equal(writeFaceRoleKey("TIDE-VERIFIER"), "verifier");
  assert.equal(writeFaceRoleKey("tide_verifier"), "verifier", "下划线拼写同一个人");
  assert.equal(writeFaceRoleKey("tide-steward"), null);

  for (const role of ["review", "reviewer", "tide-reviewer", "verify", "verifier", "tide-verifier"]) {
    const verdict = judgeWriteFacePollution({ role, change, ...snap });
    assert.equal(verdict.status, "fail", `role=${role} 必须被判`);
    assert.deepEqual(verdict.evidence.files, ["server/impl.py"]);
  }
});

test("判不了：没有可识别 change id 扣不掉 notes 前缀 ⇒ unknown，不判过", (t) => {
  const repo = makeRepo(t);
  const snap = round(repo, () => write(repo, "server/impl.py", "x = 1\n"));

  for (const change of [null, "", "a/b", ".."]) {
    const verdict = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });
    assert.equal(verdict.status, "unknown", `change=${JSON.stringify(change)} 只能是 unknown`);
    assert.equal(verdict.ok, null);
    assert.equal(verdict.reasonCode, null);
    assert.match(verdict.reason, /change id/);
  }
  assert.equal(writeFaceNotesPrefix("f19-demo"), "openspec/changes/f19-demo/notes/");
  assert.equal(writeFaceNotesPrefix("a/b"), null);
});

test("轮内净值：别人的基线脏不算本卡污染（传 baselineFiles 才做减法）", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const note = `openspec/changes/${change}/notes/reviewer-2.md`;
  // 并行会话先留下的在途改动：轮开始前就脏，不是审核轮写的。
  write(repo, "src/other-session.js", "export const inflight = 1;\n");

  const snap = round(repo, () => write(repo, note, "# review\n"));

  const naive = judgeWriteFacePollution({ role: "tide-reviewer", change, pollutedFiles: snap.pollutedFiles, headMoved: false });
  assert.equal(naive.status, "fail", "不传基线就会把别人的在途改动算到审核头上（这就是要减的理由）");

  const netted = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap });
  assert.equal(netted.status, "pass");
  assert.equal(netted.evidence.baseline, 1);
  assert.deepEqual(netted.evidence.notes, [note]);
});

test("脏文件已扣净但 HEAD 前后读不到 ⇒ unknown（不能当「没动」）", (t) => {
  const repo = makeRepo(t);
  const snap = round(repo, () => write(repo, "debug.log", "noise\n"));

  const verdict = judgeWriteFacePollution({
    role: "tide-verifier", change: "f19-demo", pollutedFiles: snap.pollutedFiles,
    headMoved: null, headBefore: null, headAfter: null,
  });

  assert.equal(verdict.status, "unknown");
  assert.equal(verdict.ok, null);
  assert.equal(verdict.evidence.headMoved, null);
  assert.match(verdict.reason, /HEAD/);
});

test("判不了：轮开始快照读不到（baselineFiles=null）⇒ unknown，不把存量脏算成本轮污染", (t) => {
  const repo = makeRepo(t);
  const snap = round(repo, () => write(repo, "server/impl.py", "x = 1\n"));

  // 收集器在轮开始读不到 git 时传 null（不是空数组）：结束快照里的脏无法归因于本轮。
  const verdict = judgeWriteFacePollution({
    role: "tide-reviewer", change: "f19-demo", pollutedFiles: snap.pollutedFiles,
    baselineFiles: null, headMoved: false,
  });

  assert.equal(verdict.status, "unknown", "开始快照读不到是 spec 点名的 unknown 情形");
  assert.equal(verdict.ok, null);
  assert.equal(verdict.reasonCode, null);
  assert.deepEqual(verdict.evidence.files, [], "算不出净值时不得点名任何文件");
  assert.equal(verdict.evidence.baseline, null);
  assert.equal(verdict.evidence.delta, null);
  assert.match(verdict.reason, /轮开始快照读不到/);
});

test("轮开始快照的 []（读了、零脏）与 null（读不到）不共用语义：同一份结束快照 fail vs unknown", (t) => {
  const repo = makeRepo(t);
  const change = "f19-demo";
  const snap = round(repo, () => write(repo, "server/impl.py", "x = 1\n"));

  assert.deepEqual(snap.baselineFiles, [], "轮开始真读到零脏——不是读不到");

  const readZero = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap, baselineFiles: [] });
  assert.equal(readZero.status, "fail", "[] 是「读了、零脏」：轮内新脏必须逐个点名");
  assert.deepEqual(readZero.evidence.files, ["server/impl.py"]);
  assert.equal(readZero.evidence.baseline, 0);

  const unreadable = judgeWriteFacePollution({ role: "tide-reviewer", change, ...snap, baselineFiles: null });
  assert.equal(unreadable.status, "unknown", "null 是「读不到」：净值算不出来，不得点名文件");
  assert.equal(unreadable.ok, null);
  assert.deepEqual(unreadable.evidence.files, []);
});

test("轮开始快照读不到但 HEAD 动过 ⇒ 仍判 fail（HEAD 不依赖基线）", () => {
  const verdict = judgeWriteFacePollution({
    role: "tide-verifier", change: "f19-demo", pollutedFiles: [], baselineFiles: null,
    headBefore: "1111111111111111111111111111111111111111",
    headAfter: "2222222222222222222222222222222222222222",
  });
  assert.equal(verdict.status, "fail");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reasonCode, WRITE_FACE_POLLUTED_REASON);
  assert.match(verdict.reason, /HEAD 动了/);
});

test("spec 场景原样：pollutedFiles=null+headMoved=false ⇒ unknown；[]+headMoved=false ⇒ pass", () => {
  const unknown = judgeWriteFacePollution({
    role: "reviewer", change: "f19-demo", pollutedFiles: null, headMoved: false,
  });
  const ok = judgeWriteFacePollution({
    role: "reviewer", change: "f19-demo", pollutedFiles: [], headMoved: false,
  });
  assert.equal(unknown.status, "unknown");
  assert.equal(unknown.ok, null);
  assert.equal(ok.status, "pass");
  assert.equal(ok.ok, true);
});

test("文件列表读不到但 HEAD 动过 ⇒ 仍判 fail（spec：与文件列表读不读得到无关）", () => {
  // 最凶的组合：回合内自己 commit 且 worktree 随后读不到（repo 被移走 / git 不可用）。
  // HEAD 是独立证据，不能因为拿不到文件列表就退化成 unknown 放行。
  const verdict = judgeWriteFacePollution({
    role: "tide-reviewer",
    change: "f19-demo",
    pollutedFiles: null,
    headBefore: "1111111111111111111111111111111111111111",
    headAfter: "2222222222222222222222222222222222222222",
  });

  assert.equal(verdict.status, "fail");
  assert.equal(verdict.ok, false);
  assert.equal(verdict.reasonCode, WRITE_FACE_POLLUTED_REASON, "fail 必须带污染 reason 码");
  assert.deepEqual(verdict.evidence.files, [], "没有文件列表可点名时不得编造文件名");
  assert.equal(verdict.evidence.headMoved, true);
  assert.match(verdict.reason, /HEAD 动了/);
});

test("接线契约：三个字符串与台账侧（lib/wave-ledger.js:2250-2252）同名常量同值", () => {
  // 2.1 与 2.2 是两份真源（lib 不反向 import server），改名漏改一边就静默漂。
  // 这里钉死字面量：谁改 2.1 的字符串，这条先红，而不是等 2.3 的端到端接线才发现。
  assert.equal(WRITE_FACE_POLLUTED_REASON, "review_face_polluted");
  assert.equal(WRITE_FACE_POLLUTED_EVENT, "task.review_polluted");
  assert.equal(WRITE_FACE_PROBE_REVIEWER, "tide-write-face-probe");
  assert.notEqual(WRITE_FACE_POLLUTED_REASON, WRITE_FACE_POLLUTED_EVENT, "reason 码与事件名不是同一个东西");
});

test("入参形态：吃收集器的 {file,orig,status} 条目、去 ./ 与重复、HEAD 可由前后 sha 推出", () => {
  const entries = [
    { file: "./src/a.js", orig: null, status: "??" },
    { file: "src/a.js", orig: null, status: "??" },
    "src\\b.js",
  ];
  const verdict = judgeWriteFacePollution({
    role: "review",
    change: "f19-demo",
    pollutedFiles: entries,
    headBefore: "0123456789abcdef0123456789abcdef01234567",
    headAfter: "0123456789abcdef0123456789abcdef01234567",
  });
  assert.equal(verdict.status, "fail");
  assert.deepEqual(verdict.evidence.files, ["src/a.js", "src/b.js"]);
  assert.equal(verdict.evidence.headMoved, false);
});

test("一键关闸：TIDE_WRITE_FACE_PROBE=off|0|false|no 关，其余（含缺省）开", () => {
  const off = (value) => writeFaceProbeEnabled({ [WRITE_FACE_PROBE_ENV]: value });
  for (const value of ["off", "OFF", " 0 ", "false", "No"]) assert.equal(off(value), false, `value=${value}`);
  for (const value of ["", "on", "1", "true", undefined, null]) assert.equal(off(value), true, `value=${value}`);
  assert.equal(writeFaceProbeEnabled({}), true, "默认开");
});

test("headSyncOnly=true：纯 origin/main 同步 merge 的 HEAD 前移 → unknown 不判污染（2026-12-17 wire-platform 误判）", () => {
  const verdict = judgeWriteFacePollution({
    role: "tide-reviewer",
    change: "wire-platform-story-evidence",
    pollutedFiles: [],
    baselineFiles: [],
    headBefore: "0c477f1013fd22caccc2fffb94c027a56afaf46a",
    headAfter: "2aaed34b291dbdfc7a7817f8f5c2d3ab386a22ae",
    headSyncOnly: true,
  });
  // 写面本身干净（无脏文件、无自有提交）→ pass；HEAD 移动记为同步而非污染。
  assert.equal(verdict.status, "pass", verdict.reason ?? "");
  assert.equal(verdict.evidence.headSyncOnly, true);
});

test("headSyncOnly=false：段内有自有提交 → 仍 fail（负例自证）", () => {
  const verdict = judgeWriteFacePollution({
    role: "tide-reviewer",
    change: "demo",
    pollutedFiles: [],
    baselineFiles: [],
    headBefore: "0123456789abcdef0123456789abcdef01234567",
    headAfter: "89abcdef0123456789abcdef0123456789abcdef",
    headSyncOnly: false,
  });
  assert.equal(verdict.status, "fail", verdict.reason);
});

test("headSyncOnly=null：算不出 → 按原纪律 fail（不静默放过）", () => {
  const verdict = judgeWriteFacePollution({
    role: "tide-reviewer",
    change: "demo",
    pollutedFiles: [],
    baselineFiles: [],
    headBefore: "0123456789abcdef0123456789abcdef01234567",
    headAfter: "89abcdef0123456789abcdef0123456789abcdef",
    headSyncOnly: null,
  });
  assert.equal(verdict.status, "fail", verdict.reason);
});
