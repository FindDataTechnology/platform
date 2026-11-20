# Design

## Context

See `proposal.md` — Why. Three facts shape the approach:

1. **两处缺口，两种修法。** 谦面缺的是代码（镜像源 `1bbb81a2d` 里没有 `lib/pack-pillars.js`），介绍页缺的是文案（`IntroView.tsx` 是键驱动，最后改于 2026-11-11，从未覆盖三支柱）。前者靠滚 tag，后者靠改键值。
2. **`sha-9364018` 已在 ccr 且已在四份生产清单里跑**（`platform.yaml`、`platform-demo.yaml`、`agent-runner-serving.yaml`、`agent-runner-c.yaml`）。它在 paas 里对应源 `3235f2720`（gitee/main HEAD），`lib/pack-pillars.js`（237 行）、`lib/team-derivation.js`（190 行）、`gateway/packs.js` 的 `preview-pillars` 路由都在，`facet/index.js` 的 `registerPackRoutes` 也在。所以跟片不需要出片。
3. **介绍页文案被 `facet-platform` 规格逐字钉死**，改文案必须同时改规格，否则后续任何人按规格比对会把这页判成违规。

## Goals / Non-Goals

**Goals:**
- 谦面与壹座对同一个 pack 渲染出同一组段落、同一组状态（`pillar-surfaces` 的「两个域名同构」）。
- 介绍页对「智能体里有什么」的说法与详情页的段落集合一致。

**Non-Goals:**
- 不修 `board` / `console` 的词汇分裂（4 个包声明 `board` 却显示「未声明看板」）。这是 fleet-packs 侧的词汇债，改它要动派生层或迁移 4 个已发布包，与本变更不是一个发布窗口。
- 不改 `AgentSpecSheet` / `derivePillars` / `deriveTeam`。它们已在壹座线上跑。
- 不给介绍页加新卡片或新段落。
- 不动 `agent-runner-b.yaml`（其源 `2b078598a` 不在 main 上，刻意钉住）。

## Decisions

### D1：跟片滚到已存在的 `sha-9364018`，不新出片

`facet.yaml` 的 image tag 从 `sha-75a3389` 改成 `sha-9364018`。

**为什么不用新片**：出片链（GHA → hkccr → relay → ccr）有 5 分钟差且要占额度，而这个 tag 已经在 ccr 里、已经在四个生产 deployment 里跑了几轮。滚过去只是让第五个消费者用同一片。

**为什么不滚到比 `9364018` 更新的 sha**：`9364018` 之后的提交（11-20 的两笔 i18n 修复）没有对应的 ccr 镜像，用了会触发 `ErrImagePull`；而 `maxSurge:0` 下 ImagePull 失败等于零副本全断，且 ArgoCD 仍会报 Synced。

**替代方案**：出全新片（含 11-20 的 i18n 修复 + 本次文案）。否决：文案改动本身就要一片，但那一片应当包含文案已经改好的内容——先滚到 `9364018` 让两域名同构立刻成立，文案改动随下一次出片进去。两步可以合并成一步，但合并要求先改文案再出片，而文案要先过五语键集校验；分开做没有额外成本，且中间态（同构但介绍页仍是旧文案）是无害的。

### D2：介绍页把三支柱写成「团队包可声明项」，不写成「智能体里有什么」的正面回答

已发布 141 个包里：99%（120/141）有 agents，但只有 7 个声明 `memory`、11 个声明 `console`、4 个声明 `board`。若把记忆/看板写成默认内容，95% 的包点进去会是「未声明」，读者会以为功能坏了。

**替代方案**：介绍页加一行实时统计（如「7 个团队包已声明记忆」）。否决：规格明文要求 intro 完全静态、不依赖任何 live API。

### D3：只改两个键，不加键

`facetIntro.subtitle` 与 `facetIntro.card.contents.body`。三张卡的结构（contents / install / version）仍然成立，只是 contents 那张内容过时。

**替代方案**：新增第四张卡「三支柱」。否决：卡片按 `CARDS = ["contents","install","version"]` 常量渲染，加卡要改组件、改五语键集、并动 `facet-platform` 里「three feature cards」的字面断言——收益不抵改动面。

### D4：规格改动追加一条一致性要求，而不是只改字面

delta 在 intro requirement 里补了一句：介绍页描述的内容类别必须与详情页能渲染的段落集合一致，不得声称详情页不渲染的类别。这样下次有人加段落时，规格会要求两处一起看，而不是只改一处。

## Risks / Trade-offs

- **跟片把 11-17 以来 50 个提交一起带上**（含 zhiyu 房间/附件/语音、publicFacing 五点、gateway 断连守卫）。→ 已核：`facet/` 目录在这一段只变了 `marketplace-repo.js` 一个文件（+88 行，仓库导出），facet 的启动面（`facet/index.js`）未动；且该片已在另外四个 deployment 里跑过，不是未验证的新代码。
- **`sha-9364018` 脱了 ccr**（历史上有过 5 分钟 relay 差的教训）。→ 动手前先 `skopeo inspect` 确认该 tag 在 ccr 里，不在就停。
- **ArgoCD 未必自动 sync facet**（历史上出现过卡旧 commit 实为 controller OOM）。→ 改完核 pod 里的实际 image digest，不看 ArgoCD 的 Synced 徽标。
- **文案改动随出片进镜，与 tag 变更不同步**。→ 中间态无害（同构但介绍页旧文案）；任务里把两步分开，出片那步单独验收。

## Migration Plan

1. 核 `sha-9364018` 在 ccr。
2. `facet.yaml` 改 tag → 提交 → ArgoCD sync → 进 pod 核 `lib/pack-pillars.js` 存在且 `/api/packs/{id}` 返回 `pillars` 键。
3. 改五语两键 → 出片 → `facet.yaml` 滚到新 tag → 核线上 bundle 含新文案。
4. 回滚：tag 改回 `sha-75a3389`（文案改动随镜像回滚，无需单独回退键值）。

## Open Questions

无。