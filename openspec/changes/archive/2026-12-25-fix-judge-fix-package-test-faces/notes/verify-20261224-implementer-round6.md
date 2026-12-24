# 实施轮 20261224（第六轮：合并 origin/main 后 HEAD 复核——四任务全绿，无源码改动）

## 起点事实（本轮 HEAD 与祖先链）

- 当前 HEAD = `7b023ac6d15550b96170738777a38d9938862f2a`（分支
  `drive/fix-judge-fix-package-test-faces`；`7b023ac6d1` 是 `origin/main` 的 merge 提交）。
- 本 change 两笔交付提交仍在 HEAD 祖先链：`b17ba23885`（1.1/1.2/1.3）、`edfe2f5916`（2.1）；
  其后交付提交 `8bd105c6fe` 只带 round5 note。
- `openspec/changes/fix-judge-fix-package-test-faces/tasks.md` 四条 checkbox 均为 `[x]`，本轮无未勾项。
- 源码字节（本轮逐条 grep 复核，行号即 HEAD）：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:250` `renderJudgeFixFiles`、
    `:309` `files: [${judgeFixFaces(fix)...}]`
  - `scripts/tide-ci-reader.mjs:42`（import）、`:1180`（reader 调 `failingFilesFromLog`）
  - `scripts/tide-run-backlog.mjs:1241` `outsideWhitelistSkips`、`:1256` `deliverySkipNoteBody`、
    `:1279` `writeDeliverySkipNote`、`:1302` `commitDelivery`、`:1359`
    `if (!plan.files.includes(note.path))`

结论：1.1 / 1.2 / 1.3 / 2.1 的代码与测试字节都在合并后的 HEAD 上，本轮不重写代码，只跑判事环与
受影响单文件套件并留证。

## 判事环真跑（本轮现跑）

```
$ openspec validate fix-judge-fix-package-test-faces --strict
Change 'fix-judge-fix-package-test-faces' is valid
ℹ [INFO] file: skip_specs is set in .openspec.yaml: change declares no spec-level behavior changes, zero deltas accepted
rc=0

$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
bl-fix-judge-fix-package-test-faces [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 3 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 7b023ac6d yet (nor for its pushed base 9591879f0)
  acceptance: pass
  openspec: pass
  lint: pass
  (dry-run: nothing written)
rc=2
```

四类判据 file-whitelist / acceptance / openspec / lint 全 pass；唯一 unknown 是 `ci`：本地
HEAD `7b023ac6d1` 尚未推到远端 lane 分支（`origin/drive/fix-judge-fix-package-test-faces`
= `9a82c2662f`），`gh run list --branch drive/fix-judge-fix-package-test-faces` 为空。
按任务规则（不 commit / 不 push / 不合并）本条不由实施岗处理；**不宣称 ci 已闭**。

## 受影响单文件套件（本机复跑，不跑全量——8GB 约束）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27  pass 27  fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29  pass 29  fail 0
$ node --test scripts/test-collector-gates.mjs              → tests 61  pass 61  fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5   pass 5   fail 0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8   pass 8   fail 0
$ node --test fd-payments/test/credential-boundary.test.mjs → tests 8   pass 8   fail 0
$ node --test scripts/test-ws-reconnect.mjs                 → tests 6   pass 6   fail 0
$ node --test gateway/facet-proxy.test.mjs                  → tests 15  pass 15  fail 0
$ node scripts/check-no-workspace-absolute.mjs
  → check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 27 documented exemption(s)
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs \
    scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
  → Checked 5 files. No fixes applied. rc=0
$ node scripts/unit-shard.mjs --list-runnable | grep -E 'judge-fix-faces|judge-fix\.test|tide-commit-during-merge'
  → fd-payments/test/judge-fix-faces.test.mjs
    scripts/lib/judge-fix.test.mjs
    scripts/test-tide-commit-during-merge.mjs
$ git diff --check → rc=0
```

（白名单里 `fd-payments/test/lost.test.mjs` 在当前树不存在；该路径是派生面范围，不是本 change
的交付物，不补造。）

## 判事环（到哪一环，如实写）

1. 工作树字节：在 HEAD 祖先链里（见上）；本轮新增仅本 note（白名单 `openspec/changes/.../notes/` 内）。
2. 未合 main：合并只走主理人。
3. 已到远端：**未验到**——本地 HEAD 未推（ci 因此 unknown，见上）。
4. 现网在跑：未验（属主理人合并后的环）。

白名单外文件（`.facet-acp-sessions.json`、`server.js`、`server/routes/knowledge.js`）是别的会话的
在途脏，未触碰。