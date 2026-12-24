# 实施轮 20261224（第十四轮：续跑第 4 轮，基线 6978bdf6f4——合并 origin/main 后复核，四任务已全部落地且全绿，无源码改动）

## 起点事实（本轮 HEAD 与祖先链）

- 任务基线 = 当前 HEAD = `6978bdf6f4`（`Merge remote-tracking branch 'origin/main' into drive/fix-judge-fix-package-test-faces`），
  分支 `drive/fix-judge-fix-package-test-faces`；交付提交 `93d17d9dc4`
  （tide(bl-fix-judge-fix-package-test-faces): fix-judge-fix-package-test-faces 交付）是 HEAD 的祖先。
- `openspec/changes/fix-judge-fix-package-test-faces/tasks.md` 四条 checkbox
  （1.1 / 1.2 / 1.3 / 2.1）均为 `[x]`，`grep -c "\- \[ \]"` = 0（无未勾项）；
  本轮不重写源码。`.openspec.yaml`：`skip_specs: true`。
- 源码字节（HEAD 逐条 grep 复核，行号即 HEAD 合并后行号）：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:250` `renderJudgeFixFiles`、
    `:309` `files: [${judgeFixFaces(fix)...}]`
  - `scripts/tide-run-backlog.mjs:1647` `outsideWhitelistSkips`、`:1685` `writeDeliverySkipNote`、
    `:1708` `commitDelivery`、`:1755` 同提交 note 逻辑（`:1765` 重试去重 `!plan.files.includes(note.path)`）、
    `:1865` `skipNoteCommitted`、`:7750` caller 侧 skip 留痕
  - `scripts/tide-ci-reader.mjs:42` import `failingFilesFromLog`、`:1180` 收集 `entry.failingFiles`
  - `fd-payments/test/judge-fix-faces.test.mjs` 四条用例（1.1 / 1.2 / 1.3 真尺子 + 负例）

## 受影响单文件套件（本轮现跑，不跑全量——8GB 约束）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27 / pass 27 / fail 0  rc=0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4  / pass 4  / fail 0  rc=0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5  / pass 5  / fail 0  rc=0
$ node --test scripts/test-collector-gates.mjs              → tests 61 / pass 61 / fail 0  rc=0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29 / pass 29 / fail 0  rc=0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8  / pass 8  / fail 0  rc=0
$ node openspec/changes/fix-judge-fix-package-test-faces/notes/evidence-20261224/probe-acceptance.mjs \
    /tmp/judge-fix-real-log-49508400227.txt
  → PROBE: 7 pass / 0 fail (log=/tmp/judge-fix-real-log-49508400227.txt, 1848535 bytes) rc=0
   faces: [".github/workflows/","e2e/","fd-payments/test/",
           "fd-payments/test/credential-boundary.test.mjs","scripts/",
           "scripts/test-market-revenue-share.mjs","scripts/test-market-unlined.mjs",
           "scripts/test-pack-badge.mjs","test/"]
$ openspec validate fix-judge-fix-package-test-faces --strict
  → Change 'fix-judge-fix-package-test-faces' is valid (skip_specs INFO) rc=0
$ node scripts/check-no-workspace-absolute.mjs
  → check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 29 documented exemption(s) rc=0
$ node_modules/.bin/biome check scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs \
    fd-payments/test/judge-fix-faces.test.mjs scripts/tide-run-backlog.mjs \
    scripts/test-tide-commit-during-merge.mjs
  → Checked 5 files in 123ms. No fixes applied. rc=0
$ git diff --check → rc=0
$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
  → bl-fix-judge-fix-package-test-faces [running] → verdict unknown (missing: ci)
    file-whitelist: pass — 1 path(s) outside derived scope — recorded, not blocking
    ci: unknown — no CI run for commit 6978bdf6f yet (nor for its pushed base a4a6bbbc7)
    acceptance: pass / openspec: pass / lint: pass
```

## 判事环（到哪一环，如实写）

1. 工作树字节：在 HEAD 祖先链里（`93d17d9dc4` → `6978bdf6f4`）；本轮新增仅本 note（白名单 `openspec/changes/.../notes/` 内）。
2. 未合 main：`git merge-base --is-ancestor HEAD origin/main` rc=1；
   `git show origin/main:scripts/lib/judge-fix.mjs | grep -c judgeFixFaces` = **0**（合并只走主理人）。
3. 已到远端：**未验到（BLOCKED, ci-no-run）**——
   - 本地 HEAD `6978bdf6f4` 不在任何远端 ref；
   - `git ls-remote origin drive/fix-judge-fix-package-test-faces` = `9a82c2662f1ae815c23ad236a48a1907baa0140d`
     （tide(bl-satellite-repo-dispatch--1.1) 交付，与本 change 无关；非快进、按纪律永不 force）；
   - 公开仓 `FindDataTechnology/platform` 无该提交 ⇒ 无 CI run ⇒ gate `ci=unknown`。
   - 按任务规则（不 commit / 不 push / 不合并）本条不由实施岗处理，**不宣称 ci 已闭**。
4. 现网在跑：未验（属主理人合并后的环）。

## 阻塞与解除条件

- BLOCKED（ci-no-run）：任务实现与验收判点本身全绿，但 lane 分支在远端被无关提交
  `9a82c2662f` 占位，交付提交（`93d17d9dc4` / merge `6978bdf6f4`）无任何远端 ref ⇒ 公开仓
  CI 永远 no-run ⇒ gate `ci=unknown` 无法收口。与第十三轮同一阻塞，未变化。
- 解除条件（调度岗/主理人侧）：把 `origin/drive/fix-judge-fix-package-test-faces`
  指向含 `93d17d9dc4` 的提交（该 ref 需强推或重建分支——非实施岗权限，且本仓纪律永不
  force），或由主理人合入 main 使快照覆盖 `scripts/lib/judge-fix.mjs#judgeFixFaces` 的树。

白名单外文件（`.facet-acp-sessions.json` 等）是别的会话的在途脏，未触碰；本次提交面只有本 note。