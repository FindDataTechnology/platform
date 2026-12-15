# 1.1 implement r3 — 失败证据读数与修复面现状

- at: 2026-12-15（第 3 轮续跑）
- baseline: f897654563abbb4cd44127fcc72b9c847220ab64
- branch: drive/fix-ci-ci-20261215-4

## acceptance（原样命令，真实退出码）

```
$ gh run view 49508400227 -R FindDataTechnology/platform --log-failed >/dev/null; echo rc=$?
rc=0
```

## 该 run 的真红点（--log-failed 实捕）

失败 job 只有 unit shard 4/5/6，e2e 全绿、workflow 本身无失败参数问题。
四份红文件：

| 文件 | shard | 现状 |
|---|---|---|
| scripts/test-pack-badge.mjs | 4 | 基线 f2b120f05 已修；复跑 `node --test` 12/12 绿 |
| scripts/test-market-revenue-share.mjs | 5 | 同上；14/14 绿 |
| scripts/test-market-unlined.mjs | 6 | 同上；3/3 绿 |
| fd-payments/test/credential-boundary.test.mjs | 5 | HEAD 读 `gateway/market.js`（re-export shim），11 个 pin 全 miss；工作树已修（读 `packages/facet-market/src/market.js`），`node --test` 8/8 绿 |

根因：facet-market-boundary 把实现搬进 `packages/facet-market/src/market.js`，旧路径只剩
re-export shim；判据读源文本的路径没跟搬家走。

## 第四处修复已在主线（本分支收编不了但不需要）

- `origin/main 03672ba0e`「fix(test): 口径闸跟实现搬家——credential-boundary 读 facet-market 真身」
  与工作树修复功能性一致（仅注释措辞不同，`git diff origin/main -- <file>` 只剩 2 行注释差异）。
- 公开快照已含该修复（verifier note `verify-20261215-112800.md` 实测记录：22103a771 第 102-104 行读真身）。

## 白名单缺口（本轮 0 白名单命中的确切原因）

- 本卡 files = `[".github/workflows/", "e2e/", "scripts/", "test/"]`，匹配语义是**根前缀**：
  `server/tide-convergence.js:173` → `f.startsWith(scope + "/")`，`fd-payments/test/...` 不命中。
- collector 据此跳过：`scripts/tide-run-backlog.mjs:717` → `skip("outside_whitelist")`
  （上一轮 7d671fed3 的 commit message 同证：该文件 skipped(outside_whitelist)）。
- 白名单内无可服务本 change 的真改动；塞无关 diff 会污染 2.1 审核的 diff 判读，不做。

## 公开 CI 现状（与本案修复面无交集）

- run 49531835078（快照 3b877a8c0）：build job = biome `InstrumentedShell` 多余依赖；
  shard6 = `lib/ci-tiering.test.mjs` cardRelevance 两条。
- 两红已由 `origin/main 04677a793` 修复；快照线（gitee/main）滞后，等下一次快照追平。
- 本树基线复跑：`lib/ci-tiering.test.mjs` 31/31 绿、`scripts/test-facet-image-files.mjs` 3/3 绿
  —— 上述红点不是本分支的代码状态。

## 结论

1.1 实质已完成：验收命令 rc=0；四红已全灭（三处在基线、第四处在 origin/main 与公开快照）。
本分支按当前白名单无法收编第四处（白名单外），但主线已有同修复，合并不会回退。
2.1/3.1 的剩余阻塞是流程面（本分支 HEAD 无该修复 → 审核见 HEAD 红；公开快照滞后 → 3.1 红），
已按事实报回调度岗。
