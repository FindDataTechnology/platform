# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `gov-politics`（政务/政法 · 柏讯 Wire）｜ 项目 `wire-gov-politics` ｜ canonical domain `gov-politics`
> 产品蓝图 `sources/product-blueprints/gov-politics.yaml`（v5, 2026-12-16）｜ 目录快照 `sources/domains.json#gov-politics`（2026-12-26T21:35:20+00:00）

## 一句话定位
**政务 / 政法 · 信息流与指标**：政务信息流不再靠人肉巡检：每个来源的水位与实时健康状态机器可查， 异常源先暴露而不是停更几天后被人发现；政体指标与实体档案收在同一工具面上， 但平台只供证据与出处，不替代专业政治判断。

- 目录定位：政务信息流与来源水位，健康状态可实时查
- 差异化：唯一把来源级水位、实时源健康、政体指标与实体档案放在同一工具面（fd-info + virtual/zhengxin）的政务域。

## 为什么做（Problem）
政务信息流来源多、口径不一，某个源停更或水位异常时，下游往往几天后才发现 （web/public/domains.json:1746）；政体指标与实体档案又散在不同系统， 无法在同一工具面取用（:1853-1868）。政心（zhengxin）把来源级水位、实时源健康、 政体指标与实体档案放在同一工具面（fd-info + virtual/zhengxin，:1835）。

- 目录口径：政务信息流来源多、口径不一，某个源停更或水位异常时，下游往往几天后才发现。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 政务信息流分析师 | 按来源看信息流与水位，哪个源异常一眼看出来，不用逐站巡检 |
| 内容链路运维/监测岗 | 每个源的健康状态机器可读，停更与水位异常在下游受害前先暴露 |
| 需要该领域结果而非通用聊天的研究者 | 政体指标与实体档案从同一工具面取数，结果带出处可溯源 |

- 适合：政务信息流分析师；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 按来源查看政务信息流与最近水位——每源有 watermark_published、last_success_at、 lag_p95_seconds 等字段可核（demo.sample 已实证，:1924-1929）
- **O2** 来源健康状态可实时查，异常先暴露——每源 status / last_error / consecutive_failures 机器可读（同一样例已实证，:1924-1929）
- **O3** 目标行为——政体指标与实体档案可经同一工具面取用；今天 domains.json 只有 outcomes/solves 文案（:1757-1760、:1853-1863）与 market-catalog 合同描述 （market-catalog.json:297-305、:313-321），无带日期的 virtual/zhengxin 调用回执， 本结果在拿到回执前不可判过

### 目录口径

- 按来源查看政务信息流与最近水位
- 来源健康状态可实时查，异常先暴露
- 政体指标与实体档案可经同一工具面取用

## 边界（Out of scope）

- 来源覆盖取决于上游站点与网络
- 能力边界以实际返回与凭据为准
- 不替代专业政治判断：fd-zhengxin 的合同描述明写「不裁定利害、不给行动建议、 群体倡导不开放」（market-catalog.json:299），本蓝图不承诺任何立场结论或行动建议
- 不承诺来源覆盖的完备性：来源覆盖取决于上游站点与网络，能力边界以实际返回与 凭据为准（web/public/domains.json:1811-1820）
- 不自建采集调度：抓取与落库归柏讯 Wire 产线，本蓝图只消费已入库的信息流与健康面
- 不覆盖 virtual/zhengxin 尚无回执的工具语义：source_status / regime_timeseries / entity_dossier 只有散文与合同描述，本蓝图只写「目标行为」，不立 ready 判据

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `gov-politics` · 柏讯 Wire（`wire`） |
| 可见性 / 状态 / 访问 | public / surface-only / public |
| 入口 | 政心（web · https://zhengxin.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v5 / 2026-12-16（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 3 / 3 / 12 |
| 目录能力面 / included | faces 3（gateway_mcp、gateway_mcp、web） · packs 1 / MCP 2 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 有 prompt |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/wire-gov-politics/06-golden-samples/verify-golden.py
node render-views.mjs packs/wire-gov-politics
node build-review.mjs packs/wire-gov-politics
node check-pack.mjs packs/wire-gov-politics
```

来源：`sources/domains.json#gov-politics` · `sources/product-blueprints/gov-politics.yaml`（v5）· sha256 见 `06-golden-samples/source-index.json`。
