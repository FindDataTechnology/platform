---
stories: [us-narrative-core-store-topic, us-narrative-projectors, us-narrative-surface]
lane: deep
---

# Proposal: facet-work-narrative — 持续工作叙事（Work Narrative P0–P2）

## Stories

- us-narrative-core-store-topic
- us-narrative-projectors
- us-narrative-surface

## Why

用户明确要求「持续工作的叙事看板」，并确认复用已经做好的智语话题/事项消息中心，不重造第二套话题系统；随后要求 P0–P2 一次做完。现状里 Goal Loop 轮次与验证、Tide change 阶段与 verify bundle、Facet work 任务与运行记录、fleet 值守报告都已经是权威台账，但分散在 PG、仓库文件与报告目录中，用户无法在一个地方看到「持续工作现在到哪了、有哪些未读变化、证据在哪、下一步是什么」，智语长期话题也缺少稳定、幂等、可追溯的投影输入。

## What Changes

1. **核心模型 `lib/work-narrative.js`（work-narrative/1）**：叙事/事件/摘要/阅读状态归一化、稳定 `narrativeId` 前缀、证据格式化、确定性 `buildNarrativeDigest`（要点与 citations 带 `[ev:<eventId>]`，digestId 默认不依赖 now）、`renderNarrativeMarkdown`、Goal 上下文投影。
2. **PG 存储 `lib/work-narrative-store.js`**：共享 5432 facet 库四表 `work_narratives`、`work_narrative_events`、`work_narrative_reads`、`work_narrative_digests`；每叙事连续 seq、稳定 eventId 幂等追加、未读 delta、markRead、摘要、未同步事件与话题游标；PG-only，未配置返回 `WORK_NARRATIVE_PG_REQUIRED`。
3. **智语长期话题复用 `lib/work-narrative-topic.js`**：按 `narrative:<id>`/已有 topicRoomId 幂等创建或复用 `room_kind='topic'` 房间；owner + `agent:facet-narrative` 成员；事件以 `clientMsgId=eventId` 发幂等 agent 消息；同步标题/标签/refs/状态（completed/archived→resolved）；同步游标与错误状态落库；测试 runtime 使用临时 schema 隔离。
4. **四类只读投影器 `lib/work-narrative-projectors.js`**：Goal Loop（契约/候选/轮次/执行/本地与 CI 验证/暂停恢复完成）、Tide change（活跃阶段、verify-evidence bundle、tasks 计数、落地/归档）、Facet work（任务声明/状态/运行记录/能力集，默认跳过 goalLoop 派生任务）、fleet 值守（steward-duty-report/1 汇总、需拍板升级）；`syncWorkNarratives` 联合编排与逐源错误隔离。
5. **用户面**：
   - `facet/narrative-routes.js`：`/api/work-narratives*` 全部读写/导出/汇总接口，鉴权/错误码与 Goal 路由一致，CORS/no-store；
   - `facet/cli/narrative-commands.mjs` + `facet/cli/facet.js`：`facet narrative list|show|sync|read|digest|export`；
   - `facet/cli/goal-commands.mjs`：Goal 写命令成功后自动尽力投影叙事（失败不破坏控制面，测试 runtime 跳过真实话题 sink）；
   - `facet/index.js`：挂载叙事路由与 `/work-narratives` 静态页（dist 缺失回退 public）；
   - `facet/web/public/work-narratives.html`：中文单文件叙事看板（筛选/同步/周报/详情/时间线/摘要/话题链接/导出）；
   - `facet/web/public/observability.html`：新增只读叙事面板与入口链接。
6. **蓝图/规格/文档/测试**：新增 `product-blueprints/work-narrative.yaml`、`openspec/specs/work-narrative/spec.md`、`docs/work-narrative.md`；新增核心/PG/路由测试并纳入 check。

## Out of scope

- 不新建第二套话题/消息/投递系统；任务义务与拍板仍归 agent_messages 账本；
- 不反向修改权威台账（仅写叙事表、阅读游标、话题同步游标与话题本身）；
- 不默认归档历史 1489 条 archived change；不调用 LLM 生成摘要；不做可编辑叙事看板；不引入 SQLite 回退。

## 判据

- `node --test test/work-narrative-core.test.mjs test/work-narrative-pg.test.mjs facet/work-narrative-routes.test.mjs` 全绿；
- `openspec validate facet-work-narrative --strict` 通过；
- `node scripts/check-product-blueprint.mjs product-blueprints/work-narrative.yaml --strict` 与 `check-product-blueprint.mjs changes --strict` 通过；
- 同步 local-wt 运行树并重启 broker 后，真实 `/work-narratives`、`/api/work-narratives`、真实 sync（goal/change/work/fleet + 智语话题）与 observability 面板冒烟通过；`tide.changes` 台账写入归档行，提交推送 gitee main。
