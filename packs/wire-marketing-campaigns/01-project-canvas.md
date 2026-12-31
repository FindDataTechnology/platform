# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `marketing`（营销（信号 → 线索 → 战役） · 柏讯 Wire）｜ 项目 `wire-marketing-campaigns` ｜ canonical domain `marketing`
> 产品蓝图 `sources/product-blueprints/marketing.yaml`（v4, 2026-12-15）｜ 目录快照 `sources/domains.json#marketing`（2026-12-26T21:35:20+00:00）

## 一句话定位
**营销 · 信号 → 线索 → 战役**：营销运营在一处看到境外采购信号、可查的实体目录与可承接咨询的公开落地页； 信号能被解析成实体并归档来源，中文营销用户从落地页进入即可开始。

- 目录定位：信号→线索→战役，营销情报一条链路跑通
- 差异化：唯一把信号→线索→战役跑通、且境外采购招标信号经自建出口层（fd-proxy-service）真实取回的营销情报链路。

## 为什么做（Problem）
营销信号、线索与战役各在一套系统里（web/public/domains.json:2025、:2117-2119）： 信号来了没人接、线索跟丢、战役复盘对不上。今天仓内可核的只是公开落地页（:2013-2018， product 200 :2207-2212）与 market-public 的实体目录真实回执（sample :2201-2206）； 境外信号经 fd-proxy-service 抓取与信号→线索→战役全链路只有散文声称（distinct :2112、 solves :2114-2145），没有带日期回执，也没有 lead/campaign 工具注册（market-catalog.json:393-417）。 本蓝图回答为什么造、给谁、做成什么样、明确不做什么，并把已有回执与尚未有回执的分开。

- 目录口径：营销信号、线索与战役各在一套系统里，信号来了没人接、线索跟丢、战役复盘对不上。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 营销运营团队 | 在落地页与 agent 处拿到可查的营销情报，境外信号有出处、线索不跟丢 |
| AI agent（营销情报助手） | 经注册的只读 MCP 查实体目录与公开信号，返回带 provenance 的结果 |
| 来访咨询者 | 打开公开落地页就能找到客服台入口并提交咨询，不必先登录 |

- 适合：营销运营团队；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 公开落地页 https://marketing.finddatatech.cloud/ 返回 200，含客服台入口，可直接承接咨询（web/public/domains.json:2013-2018、:2207-2212；status available、last_verified 2026-11-30 :2214-2217）
- **O2** agent 经 market-public/list_entities 可按实体类型查目录，返回带 code、名称、外部 anchors 的真实行（web/public/domains.json:2201-2206，source=market-public/list_entities MCP、as_of=2026-12-06）
- **O3** 目标行为——境外采购/招标信号经出口层（fd-proxy-service）真实取回并带来源与时间；今天 solves 有 18.9s/9 信号散文（web/public/domains.json:2127-2133），但本仓无带日期结构化回执，本项不可判过
- **O4** 目标行为——信号→实体→线索→战役在同一链路可见且可复盘；今天两只 MCP 均无 lead/campaign 工具（market-catalog.json:393-417），营销信号面只读 signals_recent/signals_by_entity（:409-417），本项不可判过

### 目录口径

- 信号→线索→战役一条链路可见
- 境外采购与招标信号可经出口层真实取回
- 公开落地页含客服台入口，可直接承接咨询

## 边界（Out of scope）

- 境外信号依赖出口层，可能延迟或失败
- 能力边界以实际返回与凭据为准
- 不做 CRM 流水线：今日无 lead/campaign 工具注册（market-catalog.json:393-417），「信号→线索→战役」的线索创建、战役复盘不在本蓝图可交付范围
- 不做境外信号的无凭据直连：境外信号依赖出口层、可能延迟或失败，能力边界以实际返回与凭据为准（web/public/domains.json:2088-2097）
- 不做写面/爬取控制/策略/认证/覆盖报告：market-public 是公开只读面（market-catalog.json:393-401），marketing-signals 无任何对外触达能力（:409-417）
- 不替代专业判断：domains.json not_fit 明列「要求平台替代专业判断的人」（web/public/domains.json:2054-2063）

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `marketing` · 柏讯 Wire（`wire`） |
| 可见性 / 状态 / 访问 | public / surface-only / public |
| 入口 | 营销落地页（web · https://marketing.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v4 / 2026-12-15（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 4 / 3 / 12 |
| 目录能力面 / included | faces 1（web） · MCP 2 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-11-30 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/wire-marketing-campaigns/06-golden-samples/verify-golden.py
node render-views.mjs packs/wire-marketing-campaigns
node build-review.mjs packs/wire-marketing-campaigns
node check-pack.mjs packs/wire-marketing-campaigns
```

来源：`sources/domains.json#marketing` · `sources/product-blueprints/marketing.yaml`（v4）· sha256 见 `06-golden-samples/source-index.json`。
