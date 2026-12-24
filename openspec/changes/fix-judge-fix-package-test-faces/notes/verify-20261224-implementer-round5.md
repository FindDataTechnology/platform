# 实施轮 20261224（第五轮：本轮实跑判事环——openspec strict 首次跑通 + 真尺子红绿探针）

## 起点事实（不在本轮重做已完成的事）

- 当前 HEAD = `8deb5c31cb0d1ac5fb4b93be6c5226128b127235`（分支 `drive/fix-judge-fix-package-test-faces`，
  `origin/main` = `f2334ba44a`）。
- 本 change 的两笔交付提交都在 HEAD 的祖先链里：
  - `b17ba23885` — 1.1 / 1.2 / 1.3
  - `edfe2f5916` — 2.1
- `git diff --stat 8deb5c31cb..HEAD` 为空；`openspec/changes/fix-judge-fix-package-test-faces/tasks.md`
  四条 checkbox 均为 `[x]`，与 HEAD 无差异。
- 源码字节（本轮逐条 grep 复核，行号即当前树）：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:250` `renderJudgeFixFiles`
  - `scripts/tide-ci-reader.mjs:42` / `:1180`（reader 调 `failingFilesFromLog`，文件不在本簇白名单，未改）
  - `scripts/tide-run-backlog.mjs:1241` `outsideWhitelistSkips`、`:1256` `deliverySkipNoteBody`、
    `:1279` `writeDeliverySkipNote`、`:1302` `commitDelivery`、`:1359`
    `if (!plan.files.includes(note.path))`（第三轮去重修复仍在树上）

结论：任务 1.1 / 1.2 / 1.3 / 2.1 的代码与测试都在树上，**本轮不重写代码**，只把上一轮因
PATH 丢工具而标 unknown 的两道判事环真跑一遍并留证。

## 本轮真跑（PATH 修正后 `/opt/homebrew/bin` 可用，openspec / gh 已定位）

```
$ openspec validate fix-judge-fix-package-test-faces --strict
Change 'fix-judge-fix-package-test-faces' is valid
ℹ [INFO] file: skip_specs is set in .openspec.yaml: change declares no spec-level behavior
  changes, zero deltas accepted
rc=0
```

（上一轮记的「openspec CLI not installed」是本轮 PATH 不含 `/opt/homebrew/bin` 造成的，本轮已消除。）

```
$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
bl-fix-judge-fix-package-test-faces [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 4 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 8deb5c31c yet (nor for its pushed base c115dd15a)
  acceptance: pass
  openspec: pass
  lint: pass
```

四类判据里 file-whitelist / acceptance / openspec / lint 全 pass；**唯一 unknown 是 ci**：
本地 HEAD `8deb5c31cb` 尚未推到远端 lane 分支（`origin/drive/fix-judge-fix-package-test-faces`
= `9a82c2662f`，本地领先 1 个 merge 提交 + 若干前序交付），没有对应 CI run。
按任务规则「Do NOT git commit / 不推不合并」本条不由实施岗处理；**不宣称 ci 已闭**。

## 真尺子红绿探针（本轮现跑，未改动任何源码）

```
$ node --input-type=module -e '...fileInWhitelist(target, coarse) vs judgeFixFaces...'
failingFiles= ["fd-payments/test/credential-boundary.test.mjs"]
coarseOnly(fileInWhitelist)= false
derivedFaces= [".github/workflows/","e2e/","fd-payments/test/","fd-payments/test/credential-boundary.test.mjs","scripts/","test/"]
derivedFaces(fileInWhitelist)= true
outOfScope(gateway/facet-proxy.test.mjs)= false
```

红对照仍是 12-15 丢交付的那把尺子（粗面 → `false`）；绿面由派生面命中；面只放宽不收窄
（`gateway/facet-proxy.test.mjs` 仍 `false`）。

## 受影响的单文件套件（本机复跑，不跑全量——8GB 约束）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27  pass 27  fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5   pass 5   fail 0
$ node --test scripts/test-collector-gates.mjs              → tests 61  pass 61  fail 0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29  pass 29  fail 0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8   pass 8   fail 0
$ node --test scripts/test-ws-reconnect.mjs                 → tests 6   pass 6   fail 0
$ node --test fd-payments/test/credential-boundary.test.mjs → tests 8   pass 8   fail 0
$ node scripts/check-no-workspace-absolute.mjs
  → check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 27 documented exemption(s)
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs \
    scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
  → Checked 5 files. No fixes applied. rc=0
$ node scripts/unit-shard.mjs --list-runnable | grep -E 'judge-fix-faces|judge-fix.test|tide-commit-during-merge'
  → fd-payments/test/judge-fix-faces.test.mjs
    scripts/lib/judge-fix.test.mjs
    scripts/test-tide-commit-during-merge.mjs
```

（白名单里的 `fd-payments/test/lost.test.mjs` 在当前树不存在——`ls` 报 No such file；该路径是
whitelist 派生范围，不是本 change 的交付物，不补造。）

## 判事环（到哪一环，如实写）

1. 工作树字节：在 HEAD（祖先链见上）；本轮新增仅本 note（`openspec/changes/.../notes/`）。
2. 未合 main：`origin/main` 仍无本 change 的 judge-fix 派生面字节；合并只走主理人。
3. 已到远端：**未验到**——本地 HEAD 未推（ci 因此 unknown，见上）。
4. 现网在跑：未验（属主理人合并后的环）。

白名单外文件（`.facet-acp-sessions.json`、`scripts/tide-drive.mjs`、`scripts/test-tide-drive.mjs`、
`openspec/changes/fix-drive-plan-priority/tasks.md`）是别的会话的在途物，未触碰。