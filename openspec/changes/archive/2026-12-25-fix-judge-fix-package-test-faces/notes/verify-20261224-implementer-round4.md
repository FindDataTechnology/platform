# 实施轮 20261224（第四轮：复核已交付字节 + 受影响单文件套件复跑）

## 开工先证事实（本轮基线 `c78d0232a5` 上有什么）

- 基线 `c78d0232a5` 是 `drive/fix-judge-fix-package-test-faces` 的合并头；本 change 的
  交付提交已在祖先链里：
  - `b17ba23885288af17c1b7aa44329dd879ae0acb4`（1.1 / 1.2 / 1.3：`scripts/lib/judge-fix.mjs`、
    `scripts/lib/judge-fix.test.mjs`、`fd-payments/test/judge-fix-faces.test.mjs`、
    `scripts/tide-run-backlog.mjs`、`tasks.md`、轮 1 note）
  - `edfe2f5916375f4cf70f133a41ba027f6a246426`（2.1：`scripts/tide-run-backlog.mjs`、
    `scripts/test-tide-commit-during-merge.mjs`、`tasks.md`、轮 2/3 note）
- 字节在树上：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:91-95`（`planJudgeFixes` 把
    `failingFiles`/`logText` 带进计划）、`:309`（`files:` 行用 `judgeFixFaces(fix)` 渲染）
  - `scripts/tide-ci-reader.mjs:1180-1185`（reader 调 `failingFilesFromLog` 并传给
    `planJudgeFixes`；文件不在本簇白名单，未改）
  - `scripts/tide-run-backlog.mjs:1241` `outsideWhitelistSkips`、`:1256` `deliverySkipNoteBody`、
    `:1279` `writeDeliverySkipNote`、`:1302` `commitDelivery`（`:1349-1366` note 落盘并只在
    `!plan.files.includes(note.path)` 时 push 进 `plan.files`/`plan.pathspec`）、
    `:7206-7232` caller 侧 `task.delivery_skipped` 事件（含 `noteCommitted`）
  - `fd-payments/test/judge-fix-faces.test.mjs`（4 用例）在 HEAD，且 `scripts/unit-shard.mjs`
    的 `--list-runnable` 列出它（车道内）
- `tasks.md` 四条 checkbox 在 HEAD 均为 `[x]`，逐条带验证命令与输出要点。

## 本轮复跑（受影响的单文件套件；本机不跑全量，8GB）

```
$ node --test scripts/lib/judge-fix.test.mjs                → tests 27  pass 27  fail 0
$ node --test fd-payments/test/judge-fix-faces.test.mjs     → tests 4   pass 4   fail 0
$ node --test scripts/test-tide-commit-during-merge.mjs     → tests 5   pass 5   fail 0
$ node --test scripts/test-collector-gates.mjs              → tests 61  pass 61  fail 0
$ node --test scripts/test-tide-ci-reader-judge-tree.mjs    → tests 29  pass 29  fail 0
$ node --test scripts/test-unit-shard-coverage.mjs          → tests 8   pass 8   fail 0
$ node --test scripts/test-ws-reconnect.mjs                 → tests 6   pass 6   fail 0
$ node --test fd-payments/test/credential-boundary.test.mjs → tests 8   pass 8   fail 0
$ node scripts/check-no-workspace-absolute.mjs              → OK — 0 new finding(s) (baseline 306), 27 documented exemption(s)
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs \
    scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
                                                            → Checked 5 files. No fixes applied. rc=0
```

## 本轮未复跑的判据（本机缺工具，如实记）

```
$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
  file-whitelist: pass — 31 path(s) outside derived scope — recorded, not blocking
  ci: unknown — gh run list failed: spawn gh ENOENT
  acceptance: pass
  openspec: unknown — openspec CLI not installed
  lint: pass
  verdict unknown (missing: ci,openspec)
```

`openspec` / `gh` 二进制本机不在 PATH（`command -v` 无输出），故本轮**不宣称**重跑了
`openspec validate --strict` 或 `ci`；这两项是环境缺工具，不是本 change 的字节缺陷。

## 判事环

1. 工作树字节：在 HEAD（祖先链里见上）；本轮除本 note 外无源码改动。
2. 未合 main：`origin/main` 仍无本 change 字节；合并只走主理人。
3. 白名单外文件（`.facet-acp-sessions.json`、`docs/runbooks/edge-failover.md`、
   `packs/tide-guide/README.md`、`tide-*/` 等）是别的会话/工具的在途物，未触碰。