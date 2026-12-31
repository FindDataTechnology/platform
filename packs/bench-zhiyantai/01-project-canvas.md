# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `bench`（基准（知验台 / bench） · 识律 Lex）｜ 项目 `bench-zhiyantai` ｜ canonical domain `bench`
> 产品蓝图 `sources/product-blueprints/bench.yaml`（v4, 2026-12-15）｜ 目录快照 `sources/domains.json#bench`（2026-12-26T21:35:20+00:00）

## 一句话定位
**基准 · 知验台评测**：评测与研究团队在一张表里看到法律、政务、数据本体三域的评测批次与覆盖，按域下钻到领域单元； 评测结果与应用入口同址，登录即用，不在多个控制台间切换。

- 目录定位：法律/政务/数据本体三域评测批次可列
- 差异化：唯一把法律/政务/数据本体三域评测批次聚在一张表、且能按领域单元下钻的评测面。

## 为什么做（Problem）
评测批次散在不同应用里，法律、政务、数据本体三域的评测进度无法放在一张表里看 （web/public/domains.json:916-917）。这条线今天已登记在 web/public/domains.json:895-1145： 控制台在 lawbench（:904-909，需登录 :910），MCP 面以 law-bench 出 pipeline_list / domain_list / domain_units （market-annotations.json:16524-16550、:16227、:16389），能力轴 ontology 同时被 bench 与 data-ontology 使用 （web/public/domains.json:4554-4573）。但这些只是登记面，没有一份产品蓝图回答「为什么造、给谁、 做成什么样、明确不做什么」，也没有可逐条判的验收场景——正是本蓝图要补的缺口。

- 目录口径：评测批次散在不同应用里，法律、政务、数据本体三域的评测进度无法放在一张表里看。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 评测与研究者 | 在一处看到三域评测批次进度，按域下钻到单元覆盖，不用在多个控制台间切换 |
| AI agent | 经 MCP 批量读评测批次与领域单元，不依赖控制台 UI |
| 评测基准维护者 | 看到每个批次的评分与通过项，并能按域管理评测配置 |

- 适合：评测与研究者；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 目标——法律/政务/数据本体三域评测批次可在一张表里列出，字段含 contract_type、rubric_name、score、n_passed、n_criteria、domain 标识（web/public/domains.json:1006-1015，登记 as_of 2026-11-29）；今天只有登记文案与注解 brief（market-annotations.json:16524-16550），无带日期的真实调用回执
- **O2** 目标——按领域查看批次与领域单元：domain_units 按 domain 分组返回实体与指标覆盖，bench 面可按域筛选（web/public/domains.json:1017-1025，引用 domain-demo-readiness.json code 含 law-bench、fd-bench-web 可核）；今天仓内只有文案与注解（market-annotations.json:16389），无真实回执
- **O3** 评测结果与应用入口同址：law-bench 控制台根路径 forward_auth 回 401（需鉴权），但 MCP pipeline_list 经网关 M2M 可无人值守求值（web/public/domains.json:1029-1035，gateway_m2m_probe.py 实测）

### 目录口径

- 法律/政务/数据本体三域评测批次可列
- 按领域查看批次与领域单元
- 评测结果与应用入口同址，登录即用

## 边界（Out of scope）

- 需要登录；没有公开 demo
- 能力边界以实际返回与凭据为准
- 不做数据采集、抓取调度与落库：采集归爬虫平台（site-plaza/capability-domains.json:33-51 的 crawl-platform 边界）
- 不做通用数据取数面：取数与统一语义表归 data-intelligence（site-plaza/capability-domains.json:13-31 的 data-intelligence 边界）
- 不替代专业判断：domains.json 明确「要求平台替代专业判断的人」不在适配人群（web/public/domains.json:945-954）
- 不在本仓实现 law-bench 控制台与 MCP：产品本体在 lawbench.finddatatech.cloud（web/public/domains.json:904-909、:1112-1118），本仓只登记领域、能力轴与入口

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `bench` · 识律 Lex（`lex`） |
| 可见性 / 状态 / 访问 | public / clickable / auth |
| 入口 | 知验台（web · https://zhiyantai.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v4 / 2026-12-15（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 3 / 3 / 10 |
| 目录能力面 / included | faces 1（web） · packs 1 / MCP 1 |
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
python3 packs/bench-zhiyantai/06-golden-samples/verify-golden.py
node render-views.mjs packs/bench-zhiyantai
node build-review.mjs packs/bench-zhiyantai
node check-pack.mjs packs/bench-zhiyantai
```

来源：`sources/domains.json#bench` · `sources/product-blueprints/bench.yaml`（v4）· sha256 见 `06-golden-samples/source-index.json`。
