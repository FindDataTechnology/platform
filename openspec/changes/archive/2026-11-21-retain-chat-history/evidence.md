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

## 上产与真机实证（2026-11-21）

- 出片：快照 `f6971a8`（baseCommit = 合并提交 `95d6b73d`，含 `server/chat-retention.js`），
  公开仓 `FindDataTechnology/platform` image run 44783464796 success；relay 回灌
  `law-bench/platform:sha-f6971a8 OK`；ccr digest `sha256:5dbcfdd1…`（skopeo 实证）。
- 滚片：`fd-infra-deploy` 四份同片（platform / platform-demo / agent-runner-c /
  agent-runner-serving）→ `sha-f6971a8`，闸报「4 份同片」。ArgoCD Synced，rollout ok。
- **in-pod 实证**（pod `platform-6bd9786bfc-wkjzv`，新 rs）：`/app/server/chat-retention.js`
  在位（6197 B）；`/app/db.js` 含 `auto_vacuum = INCREMENTAL` + v126；misc 路由含
  `chatRetention`。
- **迁移 v126 在两个 cell 都跑了**，且都如实打印
  `auto_vacuum is OFF on this file — … until one VACUUM runs`（生产库确为 OFF，
  代码没假装切换成功——任务 2.2 的验收就是这个诚实报告）。
- **sweep 真跑、删 0 行**（任务 4.2）：两 cell `/api/config.chatRetention` 各返回
  `lastSweep:{at,removed:0}` + `nextRunAt(+24h)` + `windowDays:90`。`at` 是真实时间戳，
  证明 sweep 已执行（排除了「从未跑」的假绿）；最老会话 2026-10-01 在窗口内，删 0 行。

## 剪除→缩文件的机制证（同节点合成库，非破坏性）

生产 1.96G 库因节点余量不足不做 VACUUM（见 tasks 5.1），但「INCREMENTAL 真能缩文件」
这一条在 cheap-7 上用一个合成库实测成立：

```
auto_vacuum=INCREMENTAL, journal WAL, 3000 行 × ~1.8KB
删 2700/3000 行（大量整页变空） → incremental_vacuum + checkpoint：
  before 6,172,672 B → after 626,688 B（page_count 1507→153）shrank=true
```

对照：同一库删一半（1500/3000）时文件**不缩**——因为每页仍留行、无整页空闲，
freelist=0 是正确的数据行为，不是缺陷。这说明剪除后能否缩取决于是否腾出整页，
而 `data/data/app.db` 里 assistant 行 `blocks` 单条达 0.5 MiB，跨窗口剪除会腾出整页。

## 5.1 / 5.2 真机完成（2026-11-21，无真实用户窗口）

5.1 一次性 VACUUM 切换 auto_vacuum（盘位回到 8.15G，驱逐线 3.21G）：
- 停三个大 cell 进程（确认无 fd 持有）→ 就地 `PRAGMA auto_vacuum=INCREMENTAL; VACUUM` → cell 自动重启。
- 结果：`1da519d4`(1931MB) / `3fdc7b8`(634MB) / `2b043ce`(459MB) 三库 **auto_vacuum 0→2**，
  `quick_check: ok`，行数不变（3216/1354/338 会话）。今日几乎不缩（freelist≈0 全活页，符合预期）。
  全程盘位最低 7.6G，未触驱逐线。运行中 cell 复查 `writable:true, journal:wal, auto_vacuum:2`。
- 加工可靠的证据：一个 `VACUUM` 期间在中途被 2GB 备份顶穿驱逐线的教训记在
  `memory/pod-tmp-backup-triggers-eviction.md`——这次全程未在 pod /tmp 落大文件。

5.2 「剪除后文件真的变小」真机证明：
- 在 `1da519d4` 的在线快照上（`sqlite.backup`，只读源、不锁活 cell）临时把窗口设 20 天，
  剪 344 个真实会话，`incremental_vacuum` 后 **1936MB → 1854MB，真缩 81MB，shrank:true**。
- 合成库同验：删 2000 个窗口外会话 → 8MB → 0MB。
- 结论：文件变小来自真实页回收（auto_vacuum=INCREMENTAL 生效），不是 freelist 数字变化。
