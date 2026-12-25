---
stories: [us-capset-verify-loop]
lane: deep
---

# Proposal: facet-capset-loop-surface — 验证反向迭代接进指标 / 读面 / 看板 / 巡检

## Stories

- us-capset-verify-loop

## Why（补齐 us-capset-verify-loop 的「看得见、被巡检」一半）

上一轮 `facet-capset-verify-loop` 交付了内核 `capability-attribution.js` 与 `facet capability attribute|propose`，
但闭环只存在于一条手动 CLI 里：

1. **指标读不到**：`facet metrics snapshot` 的 7 层 collector / 62 指标里没有任何 `capability.*`，
   验证结果反哺能力的信号（验收通过率、成本偏离、待批草稿数）进不了 `ontologyCoverage` 与日快照。
2. **看板看不见**：`observability.html` 有 L1/L3/评测 v2 面板，没有能力装配自迭代闭环面板；
   用户打开看板看不到哪些能力在被选、哪些草稿等人批。
3. **巡检不报警**：`tide-drive` 每拍有 role-quality / eval-regression 巡检，但没有 capability-loop 巡检——
   草稿只在有人手动跑 `facet capability propose` 时才出现，没人知道有草稿待批。
4. **实现可能分叉**：如果 collector/HTTP/巡检各写一遍「读 work book + catalog + 归因」，
   四张脸的数字迟早对不上。所以先抽一份共享实现，再接线。

## What Changes

1. **共享宿主库 `lib/capability-loop.js`（capability-loop/1）**
   - `readCapabilityLoop({root,space,packsDir,storeUrl,backend,since,until,env,home,generatedAt,createStore})`：
     与 `facet work` 同 root/space/store 解析（root 显式 > `FACET_ROOT` > `~/.facet`；space 显式 > `FACET_WORK_SPACE` > `local`；
     packsDir 显式 > `FACET_PACKS_DIR` > 仓内 `packs/` > `dist/guides`），打开同一 work book 读 tasks/evidence/ledger，
     经 `catalogFromPacksDir` + `capabilityAttribution` + `proposeCapabilityRevisions` 产出归因与草稿（全部 `status="draft"`，不自动应用）。
   - `capabilityLoopRound`（纯决策：有草稿才告警，草稿 id 集合不变静默、变化再 emit；dryRun 只打印）+ `prevCapabilityLoopKeysOf`。
   - `facet/cli/capability-commands.mjs` 的 `attribute|propose` 改调 `readCapabilityLoop`，输出字段保持不变。
2. **指标 collector + 本体**
   - 新增 `lib/facet-capability-collector.js`：`capability-loop` collector（L4-outcome）经 `builtinRegistry` 注册，
     发 6 个 `capability.*` 指标：`capability.snapshots` / `capability.executions` / `capability.acceptance_pass_rate`
     （无执行 → null，不写 0）/ `capability.cost_misaligned` / `capability.permission_excluded` / `capability.proposals_draft`；
     读 work book 失败 → collector `status="error"` 且无 metrics（不用 0 冒充）。
   - `lib/facet-metric-ontology.js` 增实体 `capability_loop`（L4）、6 条 wired 指标、`measures` 关系（62 指标 / 7 实体 / 15 关系）。
3. **HTTP 读面 `GET /api/capability/loop?days=1..90`（默认 7）**
   - 新增 `facet/capability-routes.js` 并入 `facet/index.js` 挂载：`resolveUser` 鉴权（匿名 401）、CORS 读头、`Cache-Control: no-store`；
     可读 200 展平 `{ok,schema,days,since,until,root,space,backend,packsDir,packs,skipped,attribution,proposals}`；
     读不到 work book → 503 `{ok:false,error:"capability_loop_unreadable",detail}` 且不带 attribution/proposals。
4. **看板 `facet/web/public/observability.html`**
   - 新增「能力装配自迭代闭环（L4）」面板：fetch `api/capability/loop?days=7`，6 张 KPI 卡（带快照卡/执行/验收通过率/成本偏离/权限排除/待批草稿）、
     能力归因明细表（入选/执行/通过率/实测均摊 tokens/成本偏差/deferred 三项/权限排除）、修订草稿列表（含「人批 + 独立复核」标注）；
     并入 `refreshAll()` 与 60s 定时刷新，失败落 `#caperr`。
5. **巡检接线 `scripts/tide-drive.mjs`**
   - 每拍 best-effort 调 `capabilityLoopPatrol`（默认 `readCapabilityLoop` 近 7 天），有草稿打印
     `tide drive: capability-loop 修订草稿 → …` 并落 `wave_events(kind='drive.capability_loop_alarm')`；
     `capabilityLoopEventSql` 原子去重（sqlite `IS NOT` / PG `IS DISTINCT FROM ...::jsonb`）；草稿集合不变静默、变化再 emit；
     无草稿/dryRun 不 emit；读失败只 warn 不中断本拍派发（与 role-quality 同一纪律）。

## Out of scope

- 不自动应用/批准草稿（草稿全部 `status="draft"` + `requiresHumanApproval`，验证体系另需独立复核）。
- 不新增指标时间桶/历史回放表（指标走现有 `facet metrics snapshot` 快照存储；窗口固定近 7 天）。
- 不改 `capability-set/1` / `capability-attribution/1` / `capability-proposals/1` 内核 schema。
- 不做看板交互式批准入口（看板只读展示，批准仍走人/工具链）。

## 判据（正例 + 负例自证）

- 正例：`lib/capability-loop.test.mjs` 注入 stub work book 得归因 + 草稿；真实空 work root 得零 totals 不报错；
  `lib/facet-capability-collector.test.mjs` 6 指标值/单位/方向与本体一致、ontologyCoverage missing 为空；
  `facet/capability-routes.test.mjs` 200 展平载荷 / 401 不读库 / 503 不带 attribution；`facet/observability-html.test.mjs` 面板与内联脚本可编译；
  `scripts/test-tide-capability-loop-wire.mjs` 首拍 emit / 同集合静默 / 变化再 emit / 事件 SQL 去重。
- 负例：collector 读失败 → `status="error"` 且 `metrics={}`；HTTP 读失败 → 503 无 attribution/proposals；
  巡检 `emit` 未触发（无草稿 / dryRun / 集合未变）。