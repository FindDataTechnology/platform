# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `video-creation`（视频创作 · 万星 Constellation）｜ 项目 `constellation-video-creation` ｜ canonical domain `video-creation`
> 产品蓝图 `sources/product-blueprints/video-creation.yaml`（v4, 2026-12-15）｜ 目录快照 `sources/domains.json#video-creation`（2026-12-26T21:35:20+00:00）

## 一句话定位
**视频创作 · 剧本到真实出片**：一句话意图变一段真实渲染的视频：剧本→分镜→生成提示词的结构化路径全程可见， 出片取回的是真产物而非占位符。

- 目录定位：剧创把剧本转成分镜与生成提示词，真出图并经 VAAS 图生视频出片
- 差异化：唯一把剧本→分镜→提示词→真实出图→图生视频全链路打通、且每步产物带 asset_id 与 file_path 可核的视频创作面。

## 为什么做（Problem）
做一条图生视频要串多个生成服务、处理鉴权与轮询；能力散在 API 里，没有一条能跑通的 创作路径（web/public/domains.json:3106-3110 dossier.problem）。剧创已登记 （:3088-3392，line=constellation，entry juchuang.finddatatech.cloud），2026-12-01 实测 已能真实出图出片（solves[0]），但仓内没有一份产品蓝图回答「为什么造、给谁、做成什么样、 明确不做什么」，也没有可逐条判的验收场景——本蓝图补这个缺口。

- 目录口径：做一条图生视频要串多个生成服务、处理鉴权与轮询；能力散在 API 里，没有一条能跑通的创作路径。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 内容创作者 | 一句剧本进、一段真实视频出；中途能看到分镜与提示词，不用自己串服务 |
| AI agent | 经 vaas-wanxing MCP 提交生成任务、轮询状态、取回产物，全链可脚本化 |
| 平台运营 | 生成额度与车道状态可控可查，探测不花钱 |

- 适合：内容创作者；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 剧本经 MCP 生成工具链拆成分镜与生成提示词，路径结构化可核（24 个生成工具，图/视频/渲染）。
- **O2** 生成任务可提交、轮询与取回真实产物——2026-12-01 实测：1024×1024 PNG 与 4.04s 960×960 mp4（solves[0] evidence）。
- **O3** 能力探测只读，不触发计费——先验车道再烧额度。

### 目录口径

- 剧创经 MCP 调 24 个生成工具（图/视频/渲染）
- 生成任务可提交、轮询与取回产物
- 能力探测只读不触发计费，可先验车道

## 边界（Out of scope）

- 生成需要登录与额度；不是所有车道都常开
- 能力边界以实际返回与凭据为准
- 不保证所有生成车道常开：boundaries 明示「生成需要登录与额度；不是所有车道都常开」（domains.json:3168-3172）
- 不做通用剪辑器：本产品交付「剧本→分镜→提示词→渲染」这条链，不做时间线剪辑/NLE 功能
- 不做真人肖像与版权素材的合规裁决：边界以实际返回与凭据为准，合规判断不属本产品
- 不做通用聊天：只服务该领域结果（audience.not_fit「只需要通用聊天的人」）

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `video-creation` · 万星 Constellation（`constellation`） |
| 可见性 / 状态 / 访问 | public / surface-only / login |
| 入口 | 剧创（web · https://juchuang.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v4 / 2026-12-15（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 3 / 3 / 10 |
| 目录能力面 / included | faces 4（web、web、gateway_mcp、web） · packs 1 / MCP 1 / tools 24 |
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
python3 packs/constellation-video-creation/06-golden-samples/verify-golden.py
node render-views.mjs packs/constellation-video-creation
node build-review.mjs packs/constellation-video-creation
node check-pack.mjs packs/constellation-video-creation
```

来源：`sources/domains.json#video-creation` · `sources/product-blueprints/video-creation.yaml`（v4）· sha256 见 `06-golden-samples/source-index.json`。
