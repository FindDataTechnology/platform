# 实施轮 20261224（第十三轮：续跑第 3 轮，基线 05f51db1fb——四任务已全部落地，本轮复核全绿，无源码改动）

## 起点事实（本轮 HEAD 与祖先链）

- 任务基线 = 当前 HEAD = `05f51db1fb3721f91e500052161bb00f46867c67`（分支
  `drive/fix-judge-fix-package-test-faces`）。
- `openspec/changes/fix-judge-fix-package-test-faces/tasks.md` 四条 checkbox
  （1.1 / 1.2 / 1.3 / 2.1）均为 `[x]`，`grep -n "\- \[ \]"` rc=1（无未勾项）；
  本轮不重写源码。
- 源码字节（HEAD 逐条 grep 复核，行号即 HEAD）：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:250` `renderJudgeFixFiles`、
    `:309` `files: [${judgeFixFaces(fix)...}]`
  - `scripts/tide-run-backlog.mjs:1241` `outsideWhitelistSkips`、`:1279` `writeDeliverySkipNote`、
    `:1302` `commitDelivery`、`:1349` 同提交 note 逻辑、`:7204` caller 侧 skip 留痕
  - `scripts/tide-ci-reader.mjs:42` import `failingFilesFromLog`、`:1180` 收集 `entry.failingFiles`
  - `fd-payments/test/judge-fix-faces.test.mjs` 四条用例（1.1 / 1.2 / 1.3 真尺子 + 负例）

## 受影响单文件套件（本轮现跑，不跑全量——8GB 约束）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27 / pass 27 / fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4  / pass 4  / fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5  / pass 5  / fail 0
$ node --test scripts/test-collector-gates.mjs scripts/test-tide-ci-reader-judge-tree.mjs \
    scripts/test-unit-shard-coverage.mjs fd-payments/test/credential-boundary.test.mjs \
    scripts/test-ws-reconnect.mjs gateway/facet-proxy.test.mjs
  → tests 127 / pass 127 / fail 0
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
  → check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 27 documented exemption(s) rc=0
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs \
    scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
  → Checked 5 files in 224ms. No fixes applied. rc=0
$ node scripts/unit-shard.mjs --list-runnable | grep -E 'judge-fix-faces|judge-fix\.test|tide-commit-during-merge'
  → fd-payments/test/judge-fix-faces.test.mjs
    scripts/lib/judge-fix.test.mjs
    scripts/test-tide-commit-during-merge.mjs
$ git diff --check → rc=0
$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
  → bl-fix-judge-fix-package-test-faces [running] → verdict unknown (missing: ci)
    file-whitelist: pass — 3 path(s) outside derived scope — recorded, not blocking
    ci: unknown — no CI run for commit 05f51db1f yet (nor for its pushed base d0dd1a1c4)
      [base recomputed: 2209cbc04 → d0dd1a1c4]
    acceptance: pass / openspec: pass / lint: pass
```

## 判事环（到哪一环，如实写）

1. 工作树字节：在 HEAD 祖先链里；本轮新增仅本 note（白名单 `openspec/changes/.../notes/` 内）。
2. 未合 main：`git merge-base --is-ancestor HEAD origin/main` rc=1；
   `git show origin/main:scripts/lib/judge-fix.mjs | grep -c judgeFixFaces` = **0**（合并只走主理人）。
3. 已到远端：**未验到（BLOCKED, ci-no-run）**——
   - 本地 HEAD `05f51db1fb` 不在任何远端 ref（`git branch -r --contains HEAD` 空）；
   - `git ls-remote origin drive/fix-judge-fix-package-test-faces` = `9a82c2662f1ae815c23ad236a48a1907baa0140d`
     （tide(bl-satellite-repo-dispatch--1.1) 交付，与本 change 无关；非快进、按纪律永不 force）；
   - `gh run list --repo FindDataTechnology/platform --commit 05f51db1fb…` → []；
     `gh run list --repo FindDataTechnology/platform --branch drive/fix-judge-fix-package-test-faces` → []。
   - 按任务规则（不 commit / 不 push / 不合并）本条不由实施岗处理，**不宣称 ci 已闭**。
4. 现网在跑：未验（属主理人合并后的环）。

## 阻塞与解除条件

- BLOCKED（ci-no-run）：任务实现与验收判点本身全绿，但 lane 分支在远端被无关提交
  `9a82c2662f` 占位，交付提交 `05f51db1fb` 无任何远端 ref ⇒ 公开仓 CI 永远 no-run ⇒
  gate `ci=unknown` 无法收口。
- 解除条件（调度岗/主理人侧）：把 `origin/drive/fix-judge-fix-package-test-faces`
  指向含 `05f51db1fb` 的提交（该 ref 需强推或重建分支——非实施岗权限，且本仓纪律永不
  force），或由主理人合入 main 使快照覆盖 `scripts/lib/judge-fix.mjs#judgeFixFaces` 的树。

白名单外文件（`.facet-acp-sessions.json`、`server.js`、`server/routes/knowledge.js`）是别的
会话的在途脏，未触碰；本次提交面只有 notes 三个文件（round11 + round12 + 本轮）。