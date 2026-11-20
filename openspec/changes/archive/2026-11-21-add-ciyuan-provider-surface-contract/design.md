## Context

本 change 只落契约，不落代码。判据基线 2026-11-18（全部实证，非推断）：

- **需求侧**：用户要求词元「能吃到定期的 sub2api 版本更新福利，同时支持除 openainext 之外的其他渠道方
  资源」，并已加入语音、图像、视频、embedding、reranking 全模态。
- **生产者侧现状**（sub2api fork 仓）：
  - 三车道（rerank/search/audio）平台映射硬编码在 `internal/lanes/pool.go:41-63`；协议族硬编码在
    `lanes/audio.go:51-62`（只认 doubao/tencent，其余落 openai）。
  - 图像准入是三个硬编码模型族前缀（`service/openai_images.go:483`），其它族的模型名在触达上游前被 400 拒。
  - embedding 目录是四条 Go 静态切片（`service/embedding_model_catalog.go:36`）。
  - 视频除 Ark seedance（`platform=openai` + `base_url` + `openai_capabilities`）与 Grok 媒体外无路由。
  - 能力快照 `/v1/ciyuan/capabilities` 已实现（`lanes/capabilities.go`），已按「null ≠ false」口径写。
  - fork 相对上游落后 196 提交 / 领先 173 提交，本地 VERSION 0.2.18，上游 0.2.21。
- **承接侧 change**（本契约的实现归属）：fork 仓 `merge-upstream-v0-2-21`（先换基线）、
  `ciyuan-lane-upstream-registry`（车道注册表）、`ciyuan-model-family-registry`（模型族配置化）、
  `ciyuan-seam-check`（缝点闸）。
- **既有 `ciyuan-*` 契约五条**全部是「实现归属 fork 仓 + 跨仓审计」形态，本条沿用。

## Goals / Non-Goals

**Goals**

- 把「支持多渠道」这个模糊需求拆成两个可判定问题（准入面 / 服务面），让实现方与审计方在同一判据上。
- 让换上游成为**内部**决策：对调用者透明。
- 让「不知道」与「确实没有」在契约层不可混同（本仓已多次栽在这条）。

**Non-Goals**

- 不复制生产者侧的字段表与实现细节（复制即漂移源，沿用 `add-ciyuan-capability-contract` 的 D1）。
- 不规定消费方 UI 形态；不规定渠道接入的商务节奏。
- 不规定「哪些渠道必须支持」——这是商务/运营决定，契约只管「支持了以后对外意味着什么」。

## Decisions

**D1 只写「准入 / 服务二分」与它的四个推论，不写渠道清单。**
契约一旦列举渠道，就变成需要随每次接渠道而改的文件，而它要约束的是**语义**而不是名单。
备选「列出当前支持的渠道矩阵」被否：名单必然滞后于实现，滞后即成为错误来源。

**D2 失败归属写成三分法（准入拒绝 / 上游故障 / 容量不足），不复用二分法。**
理由来自实测：现有实现的「准入拒绝」是 400 + 固定文案，「池空」是 503，「上游故障」是 502；
这三种在调用者侧今天已经可区分，若契约不锁死，放宽准入（`ciyuan-model-family-registry`）之后
很容易被顺手折叠成「模型不存在」，那时区分度就永久丢了。

**D3 「准入通过 ≠ 可用」写成硬禁止推断。**
这是本契约最重要的一条。业务侧最容易犯的错是把「网关没拒」当成「能跑」，然后在联调时才发现
某渠道没账号。写成禁止推断，评审时可以直接引用。

**D4 计费口径与上游无关，但**归因**必须能区分上游。**
两者看似矛盾，实则分工：**金额**取部署配置（分组价目），**可归因性**要保留供应商维度（用量行字段）。
这样换供应商不改客户账单，但运营能查「这家的失败率/成本」。

**D5 「不知道」的表示方式沿用生产者侧的既有口径，不另立。**
生产者侧已用 `null` 表达「不可得」、`false` 表达「确实没有」（`lanes/capabilities.go` 注释明写）。
契约引用该口径而不重新定义，避免双仓各写一套三分法。

## Risks / Trade-offs

- **[契约写太软，各线仍各解各的]** → D3 的禁止推断是封闭表述（「MUST NOT 把准入通过读成可用」），
  容易在评审里引用；且与 `ciyuan-capability-endpoint` 的禁止推断清单互补而非重复（那条管「字段怎么读」，
  本条管「能力怎么推定」）。
- **[双仓一致性靠人]** → 与 `add-ciyuan-capability-contract` 的 3.1 审计门同源；本 change 把它
  登记为后续项，不重复实现。
- **[契约先于实现]** → 有意如此：`ciyuan-lane-upstream-registry` 与 `ciyuan-model-family-registry`
  需要先有判据才能验收（否则验收标准会退化成「跑通了」）。契约与实现可并行，验收以真机为准。
- **[渠道商务节奏与契约冲突]** → 契约不承诺任何具体渠道，只承诺「支持后对外意味着什么」，故无冲突面。

## Migration Plan

零运行时变更。`openspec archive` 后并入 `paas/openspec/specs/ciyuan-provider-surface/`。
若 fork 侧两个承接 change 均未实施，本契约作废并删除（无代码依赖）。

## Open Questions

无。
