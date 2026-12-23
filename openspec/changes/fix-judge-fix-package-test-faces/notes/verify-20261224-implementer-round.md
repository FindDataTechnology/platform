## Implementer round — fix-judge-fix-package-test-faces（2026-12-24）

- byRole: implementer · task `bl-fix-judge-fix-package-test-faces` · branch `drive/fix-judge-fix-package-test-faces`
- tree base: `b97ccfc46dd95bc4fe311797f6e890791d75c092`（**未提交**：按任务书交 Tide 在 gate 之后提交）
- 结论：change 的四条 task 全部落地并逐条复跑；四道仓内闸绿。gate 侧的 `ci` 仍 unknown（无本树 CI run，见「判事环」）。

### 基线里是什么形状（先说清缺口，再说改法）

`b97ccfc` 的 `scripts/lib/judge-fix.mjs` 已经有 `failingFilesFromLog`，但**整条路是死的**：

| 缺口 | 证据 |
| --- | --- |
| `planJudgeFixes` 不把 `failingFiles` 带进计划 | `judge-fix.mjs:86`（改前）`out.push({changeId, workflow, path, runId, jobs})` —— reader 在 `scripts/tide-ci-reader.mjs:1183` 填的 `entry.failingFiles` 到此被丢掉，`renderJudgeFixFiles` 永远看到 `[]` |
| 提取只认 `· FAIL`/`✖` | 改前正则 `/(?:· FAIL|✖)\s+…/`：漏 TAP `not ok` + `location:`（直接 `node --test` 的 workflow 没有 shard 汇总行）、漏 `· TIMEOUT` |
| 四个粗面在有失败清单时被**替换**掉 | 改前 `...(failingFiles.length ? [] : 粗面)` —— 面收窄回旧的失血形态 |
| skip 只在 stderr 留一行 | 改前 `tide-run-backlog.mjs:7109` 一条 `console.error`，run 日志一滚就没了 |

### 改了什么（path:line）

| 文件 | 位置 | 改动 |
| --- | --- | --- |
| `scripts/lib/judge-fix.mjs` | `:91` | `planJudgeFixes` 把 `failingFiles`（含 `logText` 现解析）带进计划——修掉上面那条死路 |
| | `:130` `:145` | `normalizeFailingPath` / `normalizeFailingFiles`：CI 路径归一到仓内相对路径（剥 `file://`、GitHub `/work/<owner>/<repo>/` 根、`:line:col`；残留绝对路径一律拒收，不猜） |
| | `:163` | `judgeFixFaces`：失败文件 + 其父目录 + **四个粗面无条件保留**（面只放宽不收窄） |
| | `:198` | `failingFilesFromLog`：权威行（`· FAIL`/`· TIMEOUT`/`✖`/TAP `not ok`+`location`）优先；`file:///` 堆栈只在**没有权威行**时兜底，且只认测试形文件 |
| | `:309` | `renderJudgeFixFiles` 的 `files:` 行改用 `judgeFixFaces` |
| `fd-payments/test/judge-fix-faces.test.mjs` | 新文件 `:33` `:67` | 包内面判据（真 `fileInWhitelist` + 红对照）、1.2 回退面 |
| `scripts/lib/judge-fix.test.mjs` | `:256` `:301` `:329` `:370` | 真实 log 提取、通过件的堆栈不算失败（负例）、计划带失败清单、2.1 note |
| `scripts/tide-run-backlog.mjs` | `:1241` `:1256` `:1279` `:7187` | `outsideWhitelistSkips` / `deliverySkipNoteBody` / `writeDeliverySkipNote`，pump 在 skip 处落 note + `task.delivery_skipped` 事件 |

### 红/绿对照（真实数据，同一段判定只换 judge-fix.mjs 版本）

输入：`/tmp/ci-49508400227.log` —— run 49508400227 的 `--log-failed`，**17,463 行**（真实 CI 日志，
不是夹具）。判定：`fileInWhitelist("fd-payments/test/credential-boundary.test.mjs", faces)`。

```
pre(HEAD):  extracted=4  planFailingFiles=null  faces=4
            fileInWhitelist(fd-payments/test/credential-boundary.test.mjs)=false   ← 12-15 丢交付的那个判定
post(本树):  extracted=4  planFailingFiles=["fd-payments/test/credential-boundary.test.mjs", …]  faces=9
            fileInWhitelist(fd-payments/test/credential-boundary.test.mjs)=true
            coarse-only control: fileInWhitelist(同文件, 四个粗面)=false
```

`post faces`：`.github/workflows/ e2e/ fd-payments/test/ fd-payments/test/credential-boundary.test.mjs
scripts/ scripts/test-market-revenue-share.mjs scripts/test-market-unlined.mjs scripts/test-pack-badge.mjs test/`。

负例（真实数据，非构造）：同一次 run 里 `scripts/test-ws-reconnect.mjs` 是 `fail 0` 的通过件，
只打了一条它自己处理的 `[ws] bad JSON` 堆栈。第一版实现把它误判成失败件（extracted=5）；
改成「权威行在场时堆栈扫描让位」后回到 4 —— 判据不制造假面，见
`scripts/lib/judge-fix.test.mjs:301`。

### 复跑命令与真实输出

```
$ node --test scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
ℹ tests 31   ℹ pass 31   ℹ fail 0

$ node --test scripts/test-tide-ci-reader-judge-tree.mjs      → ℹ tests 29  pass 29  fail 0
$ node --test scripts/test-collector-gates.mjs                → ℹ tests 61  pass 61  fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs       → ℹ tests 3   pass 3   fail 0
$ node --test scripts/test-unit-shard-coverage.mjs            → ℹ tests 8   pass 8   fail 0（新文件在车道内）

$ node_modules/.bin/biome check scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs \
      fd-payments/test/judge-fix-faces.test.mjs scripts/tide-run-backlog.mjs
Checked 4 files in 473ms. No fixes applied.          # rc=0

$ node scripts/check-no-workspace-absolute.mjs
check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 27 documented exemption(s)   # rc=0

$ openspec validate fix-judge-fix-package-test-faces --strict
Change 'fix-judge-fix-package-test-faces' is valid   # rc=0（skip_specs 声明的 INFO 照旧）
```

本机不跑全量（8GB，任务书明示）：以上是全部受影响的单文件套件。

### 判事环（未走到的那一环，如实写）

1. **未提交**：任务书要求「Do NOT git commit」，交付字节留在工作树，等 Tide gate 后提交。
2. **ci=unknown**：本树没有对应的公开仓 CI run；lane 分支的 commit 不被 CI 覆盖（F17 语义）。
   所以本轮的 `ci` 面只能是 unknown，不能写成 pass。
3. **本分支此前的两次「交付提交」只带了 notes/png**（`ed5c5f2e80` files:1 = 本 change 的一条 note；
   `e78679e1d2` files:2 = 一个无关 `.mjs` + 一张 png）——feature 文件从未进过本分支任何 commit。
   这是「交付 commit 只带走白名单命中的东西」那类形态的又一例；本轮按任务书不再提交，
   以免重复同一种假交付。
4. **2.1 的运行时可见性**：note 写入与事件在 pump 里，只有 pump 从含本改动的树启动才生效
   （当前 pump 跑在 `origin/main` 的工作树上，`git show origin/main:scripts/tide-run-backlog.mjs
   | grep -c delivery_skipped` = 0）。合入 main 后重启才生效——这是接线时机，不是本机红。
