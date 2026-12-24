---
stories: [us-tide-read-surface-truth]
lane: deep
---

# Proposal: tide-read-surface-unification — 读面统一（CLI 默认读活台账）+ gate 批量读投影瘦身

## Stories

- us-tide-read-surface-truth

## Why（2026-12-24 实测，用户点名「为什么你会调查错，说明 skills 和数据获取体系错了」）

1. **默认 CLI 读冻结 sqlite 快照**：泵的 launchd plist（`cloud.finddata.tide-dispatch`）带整组 `TIDE_PG_*`，
   交互 shell 没有 → `tide status` / `tide list --json` 在终端里落到 `~/.facet/tide.db`（387MB 快照），
   看不到当天的波次（`tide list --json | grep add-facet-comm-center` 不带 env = 0 条、带 env = 101 条）。
   被读成「tide 没在派新任务」，并让会话用 raw PG 直查替代官方读面。
2. **pg-sync 64MB 帧被 gate detail 打穿**：`lib/pg-sync.js` `HALF=64MB`；台账里 8035 条 `task.gate*` 事件
   detail 合计 **133MB**，其中 `file-whitelist.evidence.outside` 一项 **120.6MB**（2026-12-19 截断前的历史行）。
   `scripts/tide-blueprint.mjs::gatesFromLedger` 整包拉 detail → `pg-sync response too large: 136002979`
   → `gateSource = unavailable` → 波次 bundle 一致性闸 `dual_end_diverges` 误判 block。
3. **读面口径没人写**：`tide-status` skill v1.12 只教 `tide status/list/show`，不要求看 `data:` 源、
   blocked 要读 `task.gate.checks` 明细、在跑要看 `session_budget where closed_at is null`。

## What

- `lib/tide-pg-url.js`：真实进程（`env === process.env`）无 `TIDE_PG_*`/PG 配置时回退读 `~/.facet/tide-pg.env`
  （`TIDE_PG_ENV_FILE` 可覆盖，KEY=VALUE）；显式 env 对象（测试夹具）与临时台账（`TIDE_DB`/`PLATFORM_DATA_DIR`
  是临时路径、`--db <tmp>`）**不读**该文件，仍走 sqlite。
- `scripts/tide.mjs`：`tide status` 首屏在 `code:` 下多一行 `data:`（`postgres user@host:port/db` 或
  `sqlite 快照 …（设 TIDE_PG_* 或写 ~/.facet/tide-pg.env 才是活台账）`）。
- `lib/wave-ledger.js`：`listTaskEventsAcrossTasks(taskIds, { slimGateDetail: true })` 投影 —— 只留
  `detail.verdict` + `detail.checks`（acceptance 的 evidence 整条保留作故事证据；其余 check 只留 id/status/reason）；
  PG 上在 SQL 内用 `jsonb_build_object/jsonb_agg` 投影（不把大 detail 搬过 64MB 帧），sqlite 上取回后 JS 同投影。
- `scripts/tide-blueprint.mjs`：`gatesFromLedger` 批量读传 `slimGateDetail: true`。
- 运维面：落 `~/.facet/tide-pg.env`（与 plist 的 `TIDE_PG_*` 一致）＋ `~/.agents/skills/tide-status/SKILL.md` v1.13.0。

## 紧急先做后补说明（2026-12-24 用户授权）

用户原话：「这个事情还蛮紧急的，你可以走tide的流程，你来做，做完再补吗」。修复先以 `fix(tide): …` 直接落
gitee/main（`8c52564068`，泵专属树 12 分钟内自动同步），本次补登记蓝图故事 + openspec change；
判据测试见 tasks.yaml（`node --test lib/wave-ledger.test.js test/tide-pg-temp-isolation.test.mjs`、
`node --test scripts/tide-blueprint.test.mjs`、`node --test scripts/tide.test.mjs`、`node --test scripts/test-pg-test-isolation.mjs`）。

## 实测结果（PG 活台账，不带 TIDE_PG_* 环境）

- 修前：`node scripts/tide.mjs status` 列 50 个旧波、看不到 `add-facet-comm-center`；`gatesFromLedger` 返回
  `ok:false reason: 台账读取失败：pg-sync response too large: 136002979`。
- 修后：`data: postgres chengsishi@127.0.0.1:5432/tide` + 当日波次可见；`gatesFromLedger({})` →
  `ok:true changes:906 evidence:409 ms:5386`（其中 `add-facet-comm-center` 的 gate 明细可读）。