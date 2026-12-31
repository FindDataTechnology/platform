# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `education`（教育（启材 · 学习伙伴与备课套件） · 柏讯 Wire）｜ 项目 `qicai-education` ｜ canonical domain `education`
> 产品蓝图 `sources/product-blueprints/education.yaml`（v5, 2026-12-25）｜ 目录快照 `sources/domains.json#education`（2026-12-26T21:35:20+00:00）

## 一句话定位
**教育 · 启材素材目录**：教师、教研团队与智能体读同一本判过许可的教育素材目录：每条素材带许可层与可回访来源， 网页匿名可查，商业平台只进元数据，订阅盯梢替代反复手动检索。

- 目录定位：许可素材目录 + 智能体学习伙伴：先修门控、FSRS 复习与互动课堂
- 差异化：唯一把许可素材目录与智能体学习闭环接在一起的教育方案：每条素材带许可层与可回访来源，学习伙伴按 208 个知识点图谱先修门控与 FSRS-6 复习，备课套件用同一份学习状态备课上课。

## 为什么做（Problem）
教育不缺内容，缺的是可信来源：素材的许可层、来源与采集时间散落各处，人和智能体都难以判断 能不能用（web/public/domains.json:2289）。启材已登记在 domains.json（:2268-2510，line=wire :2274-2275， 入口 qicai.finddatatech.cloud :2277-2282，access=none :2283），2026-12-06 首页真实抓取显示 「判过许可的目录，人和智能体读同一本」的 hero 文案与带许可层的编目卡（:2466-2474）， 但仓内没有一份产品蓝图回答「为什么造、给谁、做成什么样、明确不做什么」，也没有可逐条判的 验收场景——正是本蓝图要补的缺口。

- 目录口径：教育不缺内容，缺的是可信来源与可跟踪的学习闭环：素材的许可层、来源与采集时间散落各处，学习者之前学过什么、哪一步被先修卡住也没有连续记录。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 教师与教研团队 | 检索时直接看到每条素材的许可层与可回访来源，必要时订阅盯梢，不必逐个平台判断版权 |
| AI agent | 经只读 MCP 读到与网页同一份素材记录，不复制第二份数据、不触碰订阅写面 |
| 目录维护者 | 商业平台只登记元数据与外链的纪律落在编目流程里，订阅表与素材表隔离 |

- 适合：学生与自学者；教师与教研团队；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 网页匿名可查的素材目录，每条带许可层与可回访来源——已达成：2026-12-06 首页真实抓取 示例卡含平台（Project Gutenberg）、编号（edu.book.gutenberg.852）、类型（书籍·公版）、 许可层（cc0_pd）（web/public/domains.json:2466-2474），product 200 回执 2026-11-30（:2475-2480）。 采集时间字段是目标行为——登记于 outcomes/solves（:2291-2297、:2385-2391），抓取样例未展示该字段。
- **O2** 目标行为——智能体经只读 MCP 取到与网页同一份记录（同一许可层/来源/采集时间） （web/public/domains.json:2298-2300、:2405-2410）；domains.json 三工具名（:2343-2352）与 market-catalog.json:57-65 单册 edu-catalog + Bearer token 冲突未裁决，仓内无带日期的 MCP 调用回执。
- **O3** 目标行为——商业平台只存元数据与外链、不取正文（web/public/domains.json:2301-2303、:2353-2358； market-catalog.json:59「卡层明示未取正文」）；今天只有登记文案与目录描述，无带日期的编目回执。
- **O4** 目标行为——订阅/盯梢且唯一写面只碰订阅表、空结果与通道故障以 reason 枚举区分 （market-catalog.json:57-65、market-annotations.json:311-314）；无带日期的订阅回执。

### 目录口径

- 每条素材带许可层、可回访来源与采集时间，人与智能体读同一份记录
- 「启材 · 学习伙伴」按 208 个知识点图谱做先修门控与 FSRS-6 到期复习，学生可在 /learn 直接上课
- 「启材 · 备课套件」v6 从许可目录取料备课、生成互动课堂，并用同一份学习状态评测

## 边界（Out of scope）

- 商业平台只存元数据与外链，不取正文
- 学习页 /learn 使用匿名 cookie 轻量身份，不是账号体系；掌握度只来自作答证据，不承诺提分或替代教师判断
- 先修门控、慢答与 FSRS-6 调度采用默认阈值/参数（0.75、90 秒、权重 0.4），尚未经真实学习者校准
- 能力边界以实际返回与凭据为准
- 不抓取商业平台正文：只存元数据与外链（web/public/domains.json:2353-2358、market-catalog.json:59），本蓝图不设计任何正文采集
- 不在本仓实现教学工具本体（v5 口径修正，2026-12-25）：备课套件、互动课堂、课程组装（IMSCC / LTI 1.3）与学习状态已在启材独立线交付（docs/education-presets/README.md v5，2026-11-30；edu_classroom_mcp / edu_assembly / edu_learning_mcp），本仓只登记领域与套件入口；domains.json:2318-2326 的「要求平台替代专业判断的人」仍不在适配人群

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `education` · 柏讯 Wire（`wire`） |
| 可见性 / 状态 / 访问 | public / surface-only / none |
| 入口 | 启材 · 教育素材目录（web · https://qicai.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v5 / 2026-12-25（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 4 / 3 / 17 |
| 目录能力面 / included | faces 7（product、product、gateway_mcp、gateway_mcp、gateway_mcp、facet_pack、facet_pack） · packs 2 / skills 6 / MCP 3 |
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
python3 packs/qicai-education/06-golden-samples/verify-golden.py
node render-views.mjs packs/qicai-education
node build-review.mjs packs/qicai-education
node check-pack.mjs packs/qicai-education
```

来源：`sources/domains.json#education` · `sources/product-blueprints/education.yaml`（v5）· sha256 见 `06-golden-samples/source-index.json`。
