# 任务：tide-auto-regate-on-settle

- [x] 1.1 runner settle 钩子按 claimRole 自动 regate — **verify**: 三岗链 admit 直通。卡内验证（实测）：`node --test scripts/test-auto-regate.mjs scripts/test-tide-regate.mjs` → **12/12 pass**。auto-regate 的 8 条独立在 `scripts/test-auto-regate.mjs`，其中 1 条**真跑**：真子进程 spawn `scripts/tide-regate.mjs` + 真临时台账，断言 `task.gate` 落回同一 db、`byRole=verifier`；`scripts/test-tide-regate.mjs` 4 条 = 原有 3 条 + 1 条接线断言（hook 在 settle 分支内、交付提交之后，且 `--db` 先钉绝对路径）。node 两档：v22.23.5 全绿；sandbox 默认 v20.20.2 下 test-tide-regate 4/4 绿（测试按仓 `engines.node>=22` 解析到 node@22 起子进程，否则 better-sqlite3@13 在 v20 段错误），test-auto-regate 需 node>=22（直接 import wave-ledger）。红绿对照：把 `scripts/tide-run-backlog.mjs` 换回 HEAD 版本 → test-tide-regate 3 pass/1 fail（接线条红）、test-auto-regate 0 pass/1 fail（`SyntaxError: does not provide an export named 'autoRegateArgs'`）；字节级还原后 `shasum` 一致、复跑全绿。单测车道闸 `node --test scripts/test-unit-shard-coverage.mjs` → 8/8 pass（新文件落在 `scripts/` 车道）。实现：`autoRegateEnabled` / `autoRegateRoleOf` / `autoRegateArgs` / `runAutoRegate`（scripts/tide-run-backlog.mjs:469-535），接入点 scripts/tide-run-backlog.mjs:1698（settle 分支内）→ :1702（`runAutoRegate` 调用，交付提交之后）。

## 联动验收链（b7 观察点，2026-12-12 03:44）

F11 降级放行后，env-gated 卡在 regate 时 ci 项是否又被要求 pass（第二轮互堵）——
用 dls 卡走全链验证：settle → auto regate（F10）→ admit 降级（F11）→ steward 合并。
全链通才算「无人工收口」成立。
