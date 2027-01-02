# 01 · 项目一页纸（Project Canvas）

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28
> 项目：寻数 Tide 内容生产 · Brand Pack 复用链路（`finddata-tide-content`）｜ 领域：内容制作 ｜ 依据：`marketing/brand-packs/finddata-tide/brand-pack.json`、`marketing/content-production-fleet/*`（v9）、`marketing/content-production-roles/*`（v8）

## 一句话定位

用一套**七岗通用内容团队 + 已批准 Brand Pack（finddata-tide@0.1.0）**，把寻数/Tide 的对外内容从「每条片子临时想」变成可复用、可审、可回溯的生产链路：选题→编导方案（绑定品牌资产与定位卡）→用户确认门→制作→审片闸（唯一放行门）→分发→归因/互动。

## 为什么做 / 给谁做（Why / Who）

**今天的问题**：对外内容生产缺少统一品牌公共资产与唯一放行门，容易出现每条物料现造风格、官方资产（Logo/FACET 定义）被编造、无来源数字或绝对化宣传、泛化 AI 开场、制作位自审自放、未确认样板就进全量生产；数据侧则常把「未取得」补 0、把不同口径混在一起算出假指标。

**给谁用**：

| 角色 | 在链路里要什么 |
|---|---|
| 用户 / 业务方 | 在确认门看「内容 / 品牌资产与风格 / 物料样板」并拍板；最终拿到可交付的物料与一致的品牌形象 |
| 编导位（content-writer） | 拿到带证据的选题卡；绑定 Brand Pack、写定位卡与 3 个钩子候选、交方案包与样板 |
| 制作位（content-producer） | 确认门通过后按 playbook 生产，复用品牌资产并登记 assetManifest，不自审自放 |
| 闸位（content-reviewer） | 作为唯一放行门，按方案门→定位闸→红线/事实/质量/适配/证据链→8 维审美/创意闸裁决，走 `decide_event` |
| 分发位 / 互动位 / 归因位 | 只分发已过审且用户拍板的成品；审核后回复；按 22 项指标本体写快照并复盘 |
| 选题位 / 运营 | 无证据不立题；用日报卡、看板与控制台看七岗产出、异常与拦截 |

## outcomes（可观测判据）

来自 `content-production-fleet/cast.json` outcomes、`content-production-roles/cast.json` outcomes 与 manifest `acceptance`（a12/a15/a17/a27–a32）：

- **O1 七岗错峰、岗位与物料解耦**：七岗 preset（归因 07:00 / 选题 08:30 / 编导 09:15 / 制作 10:00 / 闸位 10:45 / 分发 11:30 / 互动 13:00 & 19:00，Asia/Shanghai），六类物料只切换 playbook，不按物料重建岗位。
- **O2 品牌公共资产层可复用**：每条对外物料绑定 Brand Pack `id@version`，登记 `reusedAssets[]` / `newAssets[]`；缺 Brand Pack 先交最小 v0.1 请用户确认；品牌层+物料层资产可审可追溯。
- **O3 确认门先于生产**：编导交方案包（定位卡 + 3 个 3 秒钩子候选 + 复用/新增资产清单 + 对应样板），用户确认「内容 / 品牌资产与风格 / 物料样板」后才进入制作；未确认不得开产。
- **O4 闸位唯一放行门**：审片结论只能经 `decide_event` 提交（`accepted` / `rejected`）；先核方案/品牌资产门，再定位闸与红线/事实/质量/适配/证据链，并逐项 1–5 分审 8 维审美/创意；缺 Brand Pack、泛化 AI 开场、定位闸不通过、任一维 <3 或均分 <3.5 即打回；第 4 轮打回升级人工。
- **O5 数据可采信、不补零**：22 项指标本体 v1（`content-production-metrics`，digest `8090c477…`）为唯一口径；快照 v8 校验（20 臂）→ rollup 22 臂；`unavailable` 写 `value:null` + `missing_reason:未取得：…`，`incomplete` 保持 `null`，不估算不补零；效果层缺 caliber 不得展示数字。

## out-of-scope（边界）

- 不做泛化 AI 助手/单次问答型内容；不服务「只想要通用聊天机器人」的受众（Brand Pack `audience.not_for`）。
- 不替用户拍板：确认门与最终分发确认必须由用户完成，Agent 不自审自放。
- 不编造官方资产：官方 Logo 源文件与安全区、品牌手册、千面（FACET）正式对外定义目前「未取得」，只能写「未取得：原因」或使用已声明的占位并请用户确认。
- 不使用无来源客户案例、性能倍率、排名；不把「全球一流」升级为「全球第一」；内部口径（如「18 槽位」）不得出现在对外物料。
- 不承诺尚未审批的模板资产：Brand Pack 13 个模板中 4 个为 `derived_from_user_confirmed_v4_style`，其余 9 个 `to_build`（片头/片尾/数据卡/PPT 母版/首屏/文档样式/图片模板/文章版式等），未建好不算已批准。
- 不把知验台消费令牌放进仓库或 pack；不在快照/rollup 中读取未授权平台数据、不生成估算值。

## 关键假设与数字

| 项 | 事实 / 来源（2026-12-28 核对） |
|---|---|
| 岗位数 | 7：`content-analyst` / `content-scout` / `content-writer` / `content-producer` / `content-reviewer` / `content-publisher` / `content-engager`（`content-production-roles/manifest.json::agents`） |
| 物料类型 | 6：视频 / PPT幻灯片 / Landing Page / 文档PDF / 图片海报 / 文章公众号长文（六类 playbook） |
| 技能数 | 10：证据台账、确认门（含 Brand Pack）、6 playbook、通用审片闸、回复策略（fleet manifest `skills`） |
| 错峰计划 | 7 岗 07:00–19:00（Asia/Shanghai），多数间隔 ≥30 分钟，互动位 13:00 与 19:00 两轮（fleet manifest `fleet.members[].cadence`） |
| Brand Pack | `finddata-tide@0.1.0`；`brand-pack.json` 标 `status: approved`、`approval: user (chat confirmation: 确认开工) @ 2026-12-27`；⚠️ `BRAND_PACK.md` 仍写「待用户确认」、`README.md` 末尾也写「待用户确认」，以 JSON 为机器真源（见 08 R-02） |
| Brand Pack 模板 | 13 条：4 条 `derived_from_user_confirmed_v4_style`（背景蓝图、竖屏字幕、竖封面、横封面）；9 条 `to_build`（片头、片尾、lower-third、数据卡、PPT 母版、Landing 首屏、文档样式、图片模板、文章版式） |
| 品牌色板 | 背景 `#F4F9FF`、表面 `#FFFFFF`、文字 `#0F1E3A`、主蓝 `#2563EB`、控制面 `#14213D`、青绿 `#0FB5A6`、紫 `#7C5CFF` |
| 口播音色 | 默认 `vaas-wanxing` `101001` 智瑜（女声，v4 用户选定）；备选 `101013` 智辉（男声）；BGM 90–104 BPM 待样板确认 |
| Logo 状态 | 未取得官方 Logo 源文件与安全区；暂以 Tide 文字字标 + 三波纹/三条水平波形线占位，需用户确认后替换 |
| 工具面 | 2 个 MCP server：`vaas-wanxing`（15 tools）、`fd-erp-ledger-mcp`（3 tools：`query_events` / `submit_event` / `decide_event`）；岗位工具面 = toolkit ∩ 本岗 mcpTools ∩ 包级 allowTools |
| 指标本体 | 22 项指标 / 3 layer concepts（产出量 9 / 质量与门禁 10 / 效果 3）/ 27 references；知验台 `content-production-metrics` v1；digest `8090c477c1ec…` |
| 校验工具自测 | 快照校验 20/20 臂、本体查询 9/9 臂、rollup 22/22 臂（2026-12-28 本机实跑）；`check_content_production_ontology.py` 通过 |
| 舰队验收臂 | `content-production-fleet/manifest.json::acceptance` 当前 **32 条**（a1–a32）；`SNAPSHOT_CONTRACT.md` 仍写「共 29 臂」，属于文档滞后（见 08 R-03） |
| manifest 校验 | 形状合法（skills 10 / mcp 2 / agents 0 或 7），但 registry pod `cheap-ts` 不可达 → `degraded=true`，allowTools 未校验；不得据此宣称全部有效（见 06 test-evidence） |

## 成功长什么样（可验收的三件事）

1. **对外物料先过门再出现**：编导方案包带 Brand Pack 绑定、定位卡、3 个钩子候选与对应样板；用户确认前，制作位不产出成品，分发位不交付。
2. **闸位说一不二**：审片结论只能经由 `decide_event` 的 `accepted` / `rejected` 留档；任一审美维度 <3 或均分 <3.5、缺 Brand Pack 或泛化 AI 开场必打回；第 4 轮打回升级人工。
3. **数字不撒谎**：每条指标快照可回溯到本体 key/来源/窗口/口径；未取得写 `null` 且原因以「未取得：」开头；rollup `incomplete`/`unavailable` 不补零、不混口径；12 条异常判据未覆盖项不冒充「已通过」。

## 来源（可复核）

- `marketing/brand-packs/finddata-tide/brand-pack.json`（schema `brand-pack/v0.1`, version 0.1.0, updated 2026-12-27）与 `BRAND_PACK.md`、`marketing/brand-packs/README.md`
- `marketing/content-production-fleet/{cast,manifest,template}.json`（v9）、`SNAPSHOT_CONTRACT.md`、`ROLLUP_AND_TRIAGE.md`、`ONTOLOGY_CONSUMPTION.md`
- `marketing/content-production-roles/{cast,manifest,template}.json`（v8）、`toolkits` 定义
- `tooling/validate_content_production_snapshots.py` / `query_content_production_ontology.py` / `rollup_content_production_snapshots.py` / `check_content_production_ontology.py`（2026-12-28 本机自测）