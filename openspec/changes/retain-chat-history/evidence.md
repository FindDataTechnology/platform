# 验收证据 — retain-chat-history

## CI 实跑（2026-11-21，公开仓 FindDataTechnology/platform 分支 `ci-retention`）

- 分支快照 HEAD `2958ace26`（对应私仓 feat/chat-retention 分支），CI run **44779965047**。
- 跑法：`make-public-snapshot.mjs` 出快照（禁品扫描 + gitleaks 均 clean）→ 推公开仓
  临时分支 `ci-retention` → `gh workflow run ci.yml --ref ci-retention`。

### 本 change 的用例：CI 实跑逐条通过

`scripts/test-chat-retention.mjs`（10 条）全部 `✔`（shard 7/8，job 136439714281）：

```
✔ fresh database opens with auto_vacuum=INCREMENTAL
✔ resolveRetentionDays: default 90, 0 disables, junk falls back
✔ 0 disables the sweep entirely — no SQL, reports disabled
✔ sessions inside the window survive with their messages intact
✔ sessions outside the window are removed, messages cascade
✔ an old conversation that was recently active is kept (delete by session activity)
✔ consecutive sweeps are idempotent
✔ a sweep never throws, even when the DB is unavailable
✔ status read reports window, counts and the last sweep
✔ an empty window is reported as disabled in the status read
```

`scripts/test-cell-disk-budget.mjs` 新增用例在同一次 CI `✔`：
`the session index (app.db*) counts toward the budget`（shard 1/8，job 136439713635）。

### 残余红：全是基线已有的，非本 change 引入

同一次 CI 里仍红的文件（lint 6 处 + 若干 unit 用例），与**基线 `main@527042d12`
（本分支基点，CI run 44777990658）逐文件比对**：

| | 基线 main | ci-retention 分支 |
|---|---|---|
| 失败文件 | 14 个 | 12 个（是上面 14 个的子集） |
| 交集外 | `test-knowledge-profile-noop` `test-pack-memory-noop` | — |

即：本分支**没有新增任何失败文件**；那两个只在基线上红的文件，在本分支被分到别的
shard 而通过了（shard 编号因新增 2 个测试文件而重排，属正常）。lint 的 6 处错误全在
`scripts/test-blueprint-member-closure.mjs` / `test-bot-sender-allowlist.mjs` /
`test-cancel-turn-target.mjs` / `test-fleet-templates.mjs` —— 本 change 未触碰。

## 真机项（未做，需生产库，见 tasks 1.3 / 4.2 / 5.1 / 5.2）

1.3 干跑、4.2 「90 天当天删 0 行」读数、5.1 一次性 VACUUM、5.2 窗口调 1 天切真数据的
文件缩小验证——都要求进生产 cell 的 app.db，按用户裁决留到上产阶段单独执行。
