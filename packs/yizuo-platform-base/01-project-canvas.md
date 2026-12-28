# 01 · 项目一页纸

> 槽位：① 项目一页纸 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 领域 `yizuo-platform`（壹座（Platform · AI 执行底座） · 壹座 Base）｜ 项目 `yizuo-platform-base` ｜ canonical domain `yizuo-platform`
> 产品蓝图 `sources/product-blueprints/yizuo.yaml`（v5, 2026-12-15）｜ 目录快照 `sources/domains.json#yizuo-platform`（2026-12-26T21:35:20+00:00）

## 一句话定位
**壹座 · AI 执行底座**：让「人只描述价值、AI 负责执行与验证」成为日常：产品蓝图与用户故事是唯一的意图来源，开发、验收、合并、面板都从它推导，人随时可介入。

- 目录定位：AI 执行底座：建团队、跑工作面，权限与运行记录可查（内部试用）
- 差异化：唯一能按角色装配 workspace（套装+专家+首屏）、实例化智能体团队值守、权限由统一 RBAC 裁决且工作面与运行记录可查可结算的 AI 执行底座。

## 为什么做（Problem）
现在能动但不能成链：团队蓝图（队伍怎么组成）与平台能力图（有什么可拼）都有，唯独「为什么造、给谁、做成什么样」没有工件；OpenSpec 的 WHEN/THEN 只活在单个 change 的 delta 里，churn 一次就归档；验收判据的单元是 task 而不是 story，于是「这个用户故事到底验没验过」没有一处能回答。

- 目录口径：团队要把多个智能体组织起来干活，缺一个能建队、分配角色、跑工作面并留下运行记录的执行底座。

## 给谁做（Roles）
| 角色 | 想要什么 |
|---|---|
| 产品拥有者（owner-developer） | 用一份蓝图说清产品为什么存在，不被执行细节淹没 |
| 主理人（合并与发布） | 只合并有证据的 change，并能一眼看到故事级验收状态 |
| 实施岗 | 拿到 change 就知道它服务哪条用户故事、验收判据是什么 |
| 验证岗 | 证据能挂回具体场景，unknown 不被当成 pass |

- 适合：内部智能体团队；需要该领域结果而非通用聊天的人
- 不适合：只需要通用聊天的人；要求平台替代专业判断的人

## 做成什么样（Outcomes）

### 产品蓝图判据

- **O1** 任意时刻能回答「这个用户故事验没验过」，答案是聚合器算出来的，不是人填的
- **O2** 每条故事都能双向追到落地它的 change（故事→change、change→故事）
- **O3** 主理人打开一块面板就能看到故事总数、verified 比例、blocked 数，无需翻目录
- **O4** 蓝图可以人机共创产出，采用前文件一个字节都不变

### 目录口径

- 按角色装配 workspace：套装、专家与首屏
- 智能体团队可按模板实例化并值守
- 工作面、运行记录与权限裁决可查，用量可结算

## 边界（Out of scope）

- 内部试用，需邀请；没有公开 demo
- 能力边界以实际返回与凭据为准
- 不做多产品组合视图（v1 单产品蓝图；跨产品聚合是下一版的事）
- 不把产品蓝图塞进 openspec/changes（生命周期不同：change 归档不带走蓝图）
- 不改 tide gate 本体（故事级是 gate 之上的纯函数聚合，不新增第五项检查）
- 不改团队蓝图 fleet-packs/blueprints（那是「队伍怎么组成」，与本文件无关）

## 关键假设与数字

| 项 | 值 |
|---|---|
| canonical 领域 / 条线 | `yizuo-platform` · 壹座 Base（`base`） |
| 可见性 / 状态 / 访问 | internal / surface-only / login |
| 入口 | 壹座（web · https://platform.finddatatech.cloud/） |
| 蓝图版本 / 更新 | v5 / 2026-12-15（product-blueprint/v1） |
| 蓝图 outcomes / roles / 用户故事 | 4 / 4 / 14 |
| 目录能力面 / included | faces 0（—） · packs 1 |
| 目录 solves 证据 | 3 条（stale 0 条） |
| status.last_verified | 2026-12-26 |
| demo 输入 | 目录未提供 demo.prompt（须如实标注） |

**关键假设**：本素材包冻结 `sources/domains.json`（快照）与产品蓝图快照，用于人机同读的规划与验收依据；线上实时状态、凭据与入口可用性以源服务实测为准，不把本包当作线上回执。

## 人机同读约定

- **Agent 读**：`index.yaml` → 01/02/03/04/05/06/07/08 的 canonical 文本；路由只看 `index.yaml` 的 `summary/readIf`。
- **人读**：`00-pack-review.html`（单页评审页，含可缩放交付图/能力图）；图/HTML 均由源重建，不可当唯一真源。
- **变更**：改源 → 槽位 rev+1 并登记 `revHistory` → `render-views.mjs` → `check-pack.mjs` → `build-review.mjs`。

## 真源与复跑

```bash
python3 tools/extract_domain_sources.py --check
python3 packs/yizuo-platform-base/06-golden-samples/verify-golden.py
node render-views.mjs packs/yizuo-platform-base
node build-review.mjs packs/yizuo-platform-base
node check-pack.mjs packs/yizuo-platform-base
```

来源：`sources/domains.json#yizuo-platform` · `sources/product-blueprints/yizuo.yaml`（v5）· sha256 见 `06-golden-samples/source-index.json`。
