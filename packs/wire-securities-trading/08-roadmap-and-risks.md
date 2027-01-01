# 08 · 路线图与风险台账

> 槽位：⑧ 路线图与风险台账 ｜ rev: 1 ｜ 更新：2026-12-28 ｜ 状态：draft
> 依据：`sources/domains.json#securities-trading`（快照 2026-12-26T21:35:20+00:00 · sha256 `4bcb0e709963…`）· `sources/product-blueprints/securities-trading.yaml` v5（2026-12-27 · sha256 `3334b041e8ff…`）· `06-golden-samples/`

## 路线图（以可验收的里程碑组织，不做日期承诺）

### M0 · 规划素材基线（已达成 · draft v1）
- 已完成：领域 `securities-trading`（证券交易（模拟盘/量化））的 8 槽位落盘；`domain-entry.json` + `product-blueprint.yaml` v5 真实拷贝；LikeC4 5 层模型；评审页可重建。
- 事实基线：faces 3 个（facet_pack, gateway_mcp, product）；蓝图 outcomes 3 / roles 3 / 用户故事 11；solves 3 条（stale 0）。

### M1 · 入口与端到端回执（下一步最近）
- 目标：用真实入口/工具复跑一条主场景（入口 模拟盘交易，state=surface-only，access=public），落时间/命令/输出摘要进 06 `test-evidence.md`。
- 前置：需先打通通道/凭据；当前为 surface-only；demo 已有 prompt 可直接拿来做复跑脚本输入。

### M2 · 证据复测与状态升级
- 逐条复核 solves（当前 stale 0 条）：目录未标 stale，但未在本包内重测。
- 复测后更新 `sources/domains.json` 或本包引用口径（改源 → rev+1 → 重渲染 → check）；未复测保持如实标注。

### M3 · 人工评审与审阅门（draft → reviewed）
- 人按 07 H1–H5 检查边界/stale/入口/人机同读/评审页；评审通过后再把槽位 status 升 reviewed、reviewedRev == rev。

### M4 · 持续同步
- 源目录/蓝图变化后：`python3 tools/extract_domain_sources.py` → 重新生成或人工合并 → `check-workspace.mjs`；禁止只改图/评审页。

## 风险台账

| ID | 风险 | 级别 | 证据 / 现状 | 缓解与下一步 | 责任 / 复查 |
|---|---|---|---|---|---|
| R-01 | 证据新鲜度（stale / 未复测） | 中 | 目录 solves stale 0 条：目录未标 stale，但未在本包内重测 | 引用保留 stale 标注；需要最新结论时实跑入口/工具并记时间与输出摘要；未跑前不写「最新实测」 | 领域负责人；每次引用前 |
| R-02 | 目录快照与产品蓝图/线上漂移 | 高 | domains.json 快照 2026-12-26T21:35:20+00:00 sha `4bcb0e709963…`；蓝图 `sources/product-blueprints/securities-trading.yaml` v5（2026-12-27）是冻结拷贝 | 复跑 `python3 tools/extract_domain_sources.py --check`；源变化时重新提取、生成 pack 并升 rev | main-agent；每月/改源后 |
| R-03 | 入口与凭据限制 | 中 | entry=模拟盘交易（web），visibility=public，state=surface-only，access=public，externalLinkAllowed=false | 在 01/05/06 明示限制；surface-only 或需凭据入口不得写成免登可试；需要实测时先开通道 | 领域 owner/运维；端到端验证前 |
| R-04 | 领域边界被越写 | 中 | 边界第一条：当前没有实时行情，下单会返回 no_quote；只读账户/持仓/成交可用；blueprint out_of_scope 5 条 | 用 05 D-02/D-06 与 00-pack-review 人工判据 H1 拦截；越界一律 out_of_scope | 评审人；每次发布前 |
| R-05 | demo / 实盘回执缺口 | 中 | 目录有 demo.prompt，但只作文档口径、未在本包复跑 | 需要端到端证据时实际访问入口并留时间、命令、输出摘要；在此之前按「文档口径」引用 | main-agent；下一里程碑 |
| R-06 | 本包只覆盖规划层，不含实现仓库变更 | 低 | 真源快照来自 `/Users/chengsishi/finddata/paas-domain-ops-all-20261227`；本包未改动领域实现仓库 | 实现变更走各自仓库的评审与 CI；本包只同步规划素材与口径 | 领域实现 owner；持续 |
| R-07 | 多领域扩展后的维护成本 | 中 | 19 个领域包/20 个 pack 共享同一脚手架与校验；目录/蓝图更新会牵动多份文本 | 统一 `tools/extract_domain_sources.py` + `scaffold_pack.py` 可复现；`check-workspace` 17/17 覆盖门禁；评审页由 build-review 生成 | main-agent；持续 |

## 待拍板问题

1. 是否在下一轮为该领域补一条真实入口/工具回执（而不是停留在目录+蓝图口径）？当前入口 state=surface-only、access=public。
2. 目录 solves 的 stale 0 条由谁/何时复测？是否需要在复测前把相关口径标为 degraded 引用？
3. 是否将本 pack 从 draft 升为 reviewed（需要人确认 07 H1–H5 与评审页）？

## 明确不做 / 本期边界
- 不改领域实现仓库、不编造线上回执/数字、不把 demo 文案当实测；不越过边界「当前没有实时行情，下单会返回 no_quote；只读账户/持仓/成交可用」。
- 不把 PNG/HTML 当唯一真源：无视觉能力的模型、Git diff 与跨版本变更都必须读文本真源。

## 下一轮直接复跑命令（按顺序）
```bash
python3 tools/extract_domain_sources.py --check
python3 packs/wire-securities-trading/06-golden-samples/verify-golden.py
node render-views.mjs packs/wire-securities-trading
node build-review.mjs packs/wire-securities-trading
node check-pack.mjs packs/wire-securities-trading
node check-workspace.mjs
python3 tools/shot_review.py packs/wire-securities-trading/00-pack-review.html
```
