# 实施轮 20261224（第八轮：合并后 HEAD 复核——四任务全绿，无源码改动）

## 起点事实（本轮 HEAD 与祖先链）

- 当前 HEAD = `34885df4b2767bd5a6af9e0c3a0a007621683d3f`（分支
  `drive/fix-judge-fix-package-test-faces`；`34885df4b2` 是 `origin/main` 的 merge 提交，
  parents `1e5b9f7722` + `1f55909f14`）。
- 本 change 两笔交付提交仍在 HEAD 祖先链：`b17ba23885`（1.1/1.2/1.3）、`edfe2f5916`（2.1）；
  其后交付提交 `1e5b9f7722` 只带 round7 note。
- `git diff 1e5b9f7722 HEAD` 只有 main 侧
  `openspec/changes/archive/2026-12-24-add-domain-blueprints-lex/notes/steward-merge.md`（1 行），
  没有覆盖本 change 任何白名单文件。
- `openspec/changes/fix-judge-fix-package-test-faces/tasks.md` 四条 checkbox 均为 `[x]`，本轮无未勾项。
- 源码字节（本轮逐条 grep 复核，行号即 HEAD）：
  - `scripts/lib/judge-fix.mjs:130` `normalizeFailingPath`、`:145` `normalizeFailingFiles`、
    `:163` `judgeFixFaces`、`:198` `failingFilesFromLog`、`:250` `renderJudgeFixFiles`、
    `:309` `files: [${judgeFixFaces(fix)...}]`
  - `scripts/tide-ci-reader.mjs:42`（import）、`:1180`（reader 调 `failingFilesFromLog`）
  - `scripts/tide-run-backlog.mjs:1241` `outsideWhitelistSkips`、`:1256` `deliverySkipNoteBody`、
    `:1279` `writeDeliverySkipNote`、`:1302` `commitDelivery`、`:1359`
    `if (!plan.files.includes(note.path))`；`:7204` caller 侧消费 `outsideWhitelistSkips`
- 白名单里 `fd-payments/test/lost.test.mjs` 在当前树不存在（该路径是派生面范围示例，不是交付物）。

结论：1.1 / 1.2 / 1.3 / 2.1 的代码与测试字节都在合并后的 HEAD 上，本轮不重写代码，只跑判事环与
受影响单文件套件并留证。

## 判事环真跑（本轮现跑）

```
$ node scripts/tide-regate.mjs bl-fix-judge-fix-package-test-faces --dry-run
bl-fix-judge-fix-package-test-faces [running] → verdict unknown (missing: ci,openspec)
  file-whitelist: pass — 3 path(s) outside derived scope — recorded, not blocking
  ci: unknown — gh run list failed: spawn gh ENOENT [base recomputed: 4475deb70 → 1f55909f1]
  acceptance: pass
  openspec: unknown — openspec CLI not installed
  lint: pass
  (dry-run: nothing written)
rc=2
```

acceptance / file-whitelist / lint 三类 pass。两项 unknown 都是本机环境缺二进制（`gh`、`openspec`
不在本会话 PATH 上），不是判据失败；本轮无法现跑 `openspec validate --strict`（上一轮 round7 在
同一树上记录为 valid rc=0）；本地 HEAD `34885df4b` 尚未推到远端 lane 分支
（`origin/drive/fix-judge-fix-package-test-faces` = `9a82c2662f`），故无 CI run。
按任务规则（不 commit / 不 push / 不合并）这两条不由实施岗处理；**不宣称 ci 已闭**。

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
$ node scripts/check-no-workspace-absolute.mjs
  → check-no-workspace-absolute: OK — 0 new finding(s) (baseline 306), 27 documented exemption(s)
$ node_modules/.bin/biome check scripts/tide-run-backlog.mjs scripts/test-tide-commit-during-merge.mjs \
    scripts/lib/judge-fix.mjs scripts/lib/judge-fix.test.mjs fd-payments/test/judge-fix-faces.test.mjs
  → Checked 5 files in 82ms. No fixes applied. rc=0
$ node scripts/unit-shard.mjs --list-runnable | grep -E 'judge-fix-faces|judge-fix\.test|tide-commit-during-merge'
  → fd-payments/test/judge-fix-faces.test.mjs
    scripts/lib/judge-fix.test.mjs
    scripts/test-tide-commit-during-merge.mjs
$ git diff --check → rc=0
```

## 判事环（到哪一环，如实写）

1. 工作树字节：在 HEAD 祖先链里（见上）；本轮新增仅本 note（白名单 `openspec/changes/.../notes/` 内）。
2. 未合 main：`origin/main` = `1f55909f14` 仍无本 change 字节（合并只走主理人）。
3. 已到远端：**未验到**——本地 HEAD 未推（ci 因此 unknown，见上）。
4. 现网在跑：未验（属主理人合并后的环）。

白名单外文件（`.facet-acp-sessions.json`、`server.js`、`server/routes/knowledge.js`）是别的
会话的在途脏，未触碰。