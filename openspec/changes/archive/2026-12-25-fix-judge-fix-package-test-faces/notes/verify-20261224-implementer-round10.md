# 实施轮 20261224（第十轮：基线 0ba8dfe538 复核——四任务全绿，无源码改动）

## 起点事实（本轮 HEAD 与祖先链）

- 任务基线 = 当前 HEAD = `0ba8dfe538ba59d793223d7fa474947d1b1f24e2`（分支
  `drive/fix-judge-fix-package-test-faces`；第一父 `b08e686e03`，第二父 `6634d02541`（origin/main））。
- 本次合并（`0ba8dfe538`）只带 origin/main 侧 `openspec/changes/fix-slice-operator-band/tasks.md`
  （+4 / -22）；`.github/`、`scripts/`、`fd-payments/test/` 零改动——本 change 的实现字节在
  HEAD 完全保留。
- `openspec/changes/fix-judge-fix-package-test-faces/tasks.md` 四条 checkbox
  （1.1 / 1.2 / 1.3 / 2.1，行 4 / 14 / 18 / 25）均为 `[x]`，本轮无未勾项、不重写源码。
- 源码字节（本轮逐条 grep 复核，行号即 HEAD）：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:250` `renderJudgeFixFiles`、
    `:309` `files: [${judgeFixFaces(fix)...}]`
  - `scripts/tide-ci-reader.mjs:42` import `failingFilesFromLog`、`:1180` 收集、`:1183`
    `entry.failingFiles`
  - `scripts/tide-run-backlog.mjs:1241` `outsideWhitelistSkips`、`:1256` `deliverySkipNoteBody`、
    `:1279` `writeDeliverySkipNote`、`:1302` `commitDelivery`、`:1349` `lostSkips`、
    `:1359` `!plan.files.includes(note.path)` 去重、`:7220`/`:7227`/`:7229` caller 侧消费
  - `fd-payments/test/judge-fix-faces.test.mjs:33`/`:60`/`:67`/`:78` 四条用例

## 判事环真跑（本轮现跑）

```
$ openspec validate fix-judge-fix-package-test-faces --strict
Change 'fix-judge-fix-package-test-faces' is valid
ℹ [INFO] file: skip_specs is set in .openspec.yaml: change declares no spec-level behavior changes, zero deltas accepted
rc=0

$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
bl-fix-judge-fix-package-test-faces [running] → verdict unknown (missing: ci)
  file-whitelist: pass — 3 path(s) outside derived scope — recorded, not blocking
  ci: unknown — no CI run for commit 0ba8dfe53 yet (nor for its pushed base 6634d0254)
  acceptance: pass
  openspec: pass
  lint: pass
  (dry-run: nothing written)
rc=2（dry-run：unknown 非零）
```

## 受影响单文件套件（本机复跑，不跑全量——8GB 约束）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27  pass 27  fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5   pass 5   fail 0
$ node --test scripts/test-collector-gates.mjs              → tests 61  pass 61  fail 0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29  pass 29  fail 0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8   pass 8   fail 0
$ node --test fd-payments/test/credential-boundary.test.mjs → tests 8   pass 8   fail 0
$ node --test scripts/test-ws-reconnect.mjs                 → tests 6   pass 6   fail 0
$ node --test gateway/facet-proxy.test.mjs                  → tests 15  pass 15  fail 0
$ node openspec/changes/fix-judge-fix-package-test-faces/notes/evidence-20261224/probe-acceptance.mjs /tmp/judge-fix-real-log-49508400227.txt
  → PROBE: 7 pass / 0 fail (log=/tmp/judge-fix-real-log-49508400227.txt, 1848535 bytes) rc=0
$ node scripts/check-no-workspace-absolute.mjs
  → check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 27 documented exemption(s)
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs \
    scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
  → Checked 5 files in 49ms. No fixes applied. rc=0
$ node scripts/unit-shard.mjs --list-runnable | grep -E 'judge-fix-faces|judge-fix\.test|tide-commit-during-merge'
  → fd-payments/test/judge-fix-faces.test.mjs
    scripts/lib/judge-fix.test.mjs
    scripts/test-tide-commit-during-merge.mjs
$ git diff --check → rc=0
```

## 判事环（到哪一环，如实写）

1. 工作树字节：在 HEAD 祖先链里；本轮新增仅本 note（白名单 `openspec/changes/.../notes/` 内）。
2. 未合 main：`origin/main` 里 `git show origin/main:scripts/lib/judge-fix.mjs | grep -c judgeFixFaces`
   = **0**（合并只走主理人）。
3. 已到远端：**未验到**——本地 HEAD `0ba8dfe538` 不在
   `origin/drive/fix-judge-fix-package-test-faces`（=`9a82c2662f`）祖先链里
   （`git merge-base --is-ancestor HEAD origin/...` → rc=1）；按任务规则（不 commit / 不 push /
   不合并）本条不由实施岗处理，`ci` 仍 unknown，**不宣称 ci 已闭**。
4. 现网在跑：未验（属主理人合并后的环）。

白名单外文件（`.facet-acp-sessions.json`、`server.js`、`server/routes/knowledge.js`）是别的
会话的在途脏，未触碰；notes 下既有未跟踪 verify-*.md 与本轮无关、未触碰。