# Proposal

## Why

三支柱（记忆 / 看板 / 团队编制）的派生与渲染已经落地，但只有**包详情页**吃到了它。谦面的介绍页 `#/` 仍是 2026-11-11 的口径，只说「技能、MCP 引用与 Agent 人格」——三桶时代的话。更糟的是谦面跑的那片镜像（`sha-75a3389`，源 `1bbb81a2d`）里 `lib/pack-pillars.js` 与 `lib/team-derivation.js` 整个文件都不存在，`gateway/packs.js` 也没有 `pack.pillars =` 那一行：同一个包在壹座详情页有三支柱段落，在谦面没有。`pillar-surfaces` 规格里「两个域名同构」那条被线上实打实违反。

顺带查清一件事：`board`（顶层键）与 `console` 是两套词汇，4 个包声明了 `board` 却显示「本包未声明看板」。这是词汇债，不是派生缺陷——本变更只记录，不改派生。

## What Changes

- **谦面跟片到 `sha-9364018`**：`fd-infra-deploy/all-services/prod/facet.yaml` 一处 tag 变更，从 `sha-75a3389`（源 `1bbb81a2d`，11-17）升到与 platform / platform-demo / agent-runner-serving / agent-runner-c 同片。**零构建**——该 tag 已在 ccr、已在四份生产清单里跑。
- **介绍页文案对齐三支柱**：改 `facetIntro.subtitle` 与 `facetIntro.card.contents.body`（五语），把「技能 / MCP 引用 / 角色人格」扩为「技能 / 工具面 / 角色人格，团队模板还可带记忆、看板与编制」，并写明「声明了的逐段呈现，没有的显式写未声明」。
- **`facet-platform` 规格同步**：intro 视图那条 requirement 逐字钉死了旧文案（「a subtitle stating that packs bundle skills, MCP references, and agent personas」），改文案必须同时改规格，否则下一个人按规格回滚。
- **不改**：`AgentSpecSheet`、`derivePillars`、`deriveTeam`（已落地且已上在壹座）；不加新卡片；不把记忆/看板写成默认叙事（141 个已发布包里只有 7 个声明 memory、11 个声明 console、4 个声明 board——95% 的包点进去会是「未声明」，所以它们只能是「可声明项」而非「有什么」的正面回答）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `facet-platform`: 介绍视图 requirement 的文案事实从「三桶」改为「三桶 + 可选三支柱」，并要求介绍页与包详情页在描述「智能体里有什么」时口径一致。

## Impact

- **代码**：`paas/web/src/locales/{zh-CN,en,es,fr,ja}/common.json` 两个键；`paas/facet/web/src/IntroView.tsx` 不读新键、不需改（它已是键驱动）。
- **部署**：`fd-infra-deploy/all-services/prod/facet.yaml` 一处 image tag。文案那部分要随下一次出片进镜；tag 变更本身不需要出片。
- **规格**：`paas/openspec/specs/facet-platform/spec.md` 的 intro requirement。
- **不受影响**：壹座（`platform.yaml` 已是同片）、`agent-runner-b.yaml`（其源 `2b078598a` 不在 main 上，刻意钉住）、`fleet-packs` 里 4 个用 `board` 的包（词汇债另记）。
- **风险**：跟片把 11-17 以来 50 个提交一起带上（含 zhiyu 房间/附件/语音、publicFacing 五点、gateway 断连守卫）。其中 `facet/` 目录只变了 `marketplace-repo.js` 一个文件（+88 行，仓库导出），facet 启动面未动。
