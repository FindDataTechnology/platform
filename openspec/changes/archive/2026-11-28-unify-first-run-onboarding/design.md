# Design

## Context

见 `proposal.md - Why`。实现这一单需要知道的现状（已核对源码，非推测）：

- 首启痕迹今天分散在**三处互不知情**的存储：客户端 `localStorage` 的 `onboarding.tour.done` / `onboarding.tour.desktop.done`（`web/src/components/OnboardingTour.tsx`），与服务端 profile 文档 `onboarding.intent:<email>` 里由 `answeredAt` / `skipped` / `wantsTeam` 推导的 `needsQuestionnaire`（`server/onboarding.js`）。
- profile 文档已存在于偏好表（per cell，`AUTH_MODE=none` 下身份统一为 `owner@local`），字段 `{roles, note, skipped, answeredAt, wantsTeam}`。
- 服务端已有两条写入路径：`POST /api/onboarding/answers`（写 profile + 角色指派，返回 plan）与 `POST /api/onboarding/provision`（装包 + 选默认专家）。造团队门走 `answers` 的 `wantsTeam` 分支。
- 客户端 `web/src/lib/packGuides.ts` 的 `PACK_GUIDES` 已是空壳；recipe 的 `prompts` 字段无内容可消费。
- `STARTER_TEAMS`（同文件）是**有真内容**的首启班程序列，含 `preferred` 项（`客服班组`），已有 guide/安装通道与 e2e 对齐测试。

## Goals / Non-Goals

**Goals:**
- 一份**服务端、按用户、跨设备**的首启阶段作为唯一真相，客户端只据它渲染。
- 每个阶段**只有一套前景引导面**可见；造团队门降为不占位次级入口。
- 首个成果引导可落地且可测：装首选班组 → 落到其成果面。
- 老标记**无损迁移**、幂等、不重弹已被用户关掉的引导。
- 段迁移留可读事件，让"有没有效"第一次可判。

**Non-Goals:**
- 不新写按角色的欢迎提示内容，不激活 recipe `prompts`（留待专门 change）。
- 不重写桌面本地机群步（只改它在序列中的挂载点）。
- 不改帮助中心三 tab 结构，不改市场详情页的使用指南卡。
- 不改角色/布局/recipe 的既有语义。

## Decisions

### D1. 阶段存进既有 profile 文档，不另起存储

`stage: "new" | "role_answered" | "provisioned" | "done"` 追加到 `onboarding.intent:<email>` 文档。理由：跨设备语义已经由这份 per-cell 偏好 + 身份解析提供，另建表等于把"首启"和"意图"撕成两份会漂移的真相。备选（独立 stage key）被否：多一个键就多一处同时机写入。

**迁移（一次性、幂等）**：profile 无 `stage` 时按以下规则补：

```
已答角色(answeredAt 且 roles 非空)        -> provisioned
skipped / wantsTeam                       -> done
空 profile + 客户端 legacyTourDone=true    -> done
其余                                       -> new
```

`stage` 一旦写入不再被迁移覆盖，保证"用户迁移后产生的新进度不被回滚"（spec: migration idempotent）。

### D2. 迁移需要客户端补一个信号，用幂等 POST 而非改 GET 语义

`localStorage` 的 legacy marker 只有浏览器有、服务端读不到。故 `GET /api/onboarding/profile` 保持只读，额外返回 `stage`（未迁移时为 `null`）；客户端读到 `stage === null` 时**调一次** `POST /api/onboarding/migrate`，body 带 `{ legacyTourDone, legacyDesktopDone }`。服务端按 D1 规则写 stage 并返回；已迁移则原样返回、不重算。理由：GET 不产生写副作用，迁移仍只发生一次。备选（GET 带 hint 直接迁移）被否：违反只读语义，且代理/预取会意外触发写。

### D3. 阶段迁移只前进，用一个受保护的 stage 端点收口

新增 `POST /api/onboarding/stage`，body `{ to }`，服务端只接受**前向**迁移（`new→role_answered→provisioned→done`，且允许跳过中间态如 `new→provisioned`、`provisioned→done`；拒绝任何回退）。现有的 `answers` / `provision` 路由在写成功时顺带推进（`answers` 真答 → `role_answered`；`skipped`/`wantsTeam` → `provisioned`；`provision` 成功 → `provisioned`）。首个成果引导的完成/跳过由客户端调 `stage {to:"done"}`。帮助中心**重放不写 stage**（只在客户端重现引导面），因此不破 D1 的"只前进"。

理由：把"能改阶段"收敛到一个带校验的端点，避免四处各写各的阶段；回退只经"设置里重选角色"（该路径显式把 stage 置回 `role_answered`，是一条被承认的重开，不是隐式回退）。

### D4. 首个成果引导 = 装首选班组 + 落到成果面，不跑 fleet

引导步在 `provisioned` 显示，动作是安装 `STARTER_TEAMS` 的 `preferred` 项（走既有市场安装通道，点击即那次显式确认），装完把其 agent 纳入选择器并打开其成果面（看板或首个 agent）。**不**在浏览器强求"跑一轮 fleet"——那依赖萬星运行时，属桌面机群步的因果，强塞会让本单失控。市场不可达且无 bundle 兜底时，步内明示"暂不可用"并允许关闭（spec: unreachable 不卡死）。

### D5. 排他时序在客户端按 stage 渲染，不靠隐藏旧组件

`ChatWelcome` 读 `stage`：`new` 渲染问卷、`role_answered` 渲染确认清单、`provisioned` 渲染成果引导、`done` 都不渲染。造团队门从"建议提问卡之上"移到**之下**，且当确认清单或成果引导可见时隐藏。理由：把"谁可见"从一个隐式竞态（两组件各判各的）变成对 stage 的一次显式分支。备选（保留位置靠 z-index/尺寸挤开）被否：那正是今天互相打架的根因。

### D6. 埋点写 JSONL，失败不阻断

每次 stage 迁移成功后向 `<PLATFORM_DATA_DIR>/onboarding-events.jsonl` append 一行 `{at, email, from, to, source}`（source ∈ 问卷/skip/activate/guidance/replay/migrate）。写失败仅告警、不回滚迁移（spec: telemetry failure 不阻断）。理由：append-only 文件运维可直接 grep/计数，零新依赖；备选（进 DB 表）被否：多一张表、迁移成本，收益不抵。

## Risks / Trade-offs

- **[迁移的跨设备竞态]** 用户在两台设备上同时首次加载，一台（有 legacy marker）迁成 `done`、另一台（无 marker）迁成 `provisioned`，谁先写谁赢 → 影响仅"是否多看一次可关闭的成果引导"，不会回退已答问卷（answered→provisioned 本身也合理）。缓解：D1 幂等 + 只前进；迁移后永不重弹问卷。
- **[老用户被推去看新引导]** 已答问卷的老用户迁移为 `provisioned`，会看到一次新成果引导 → 这是有意的"让老用户也尝到改进"，且可跳过；底部风险是打扰，用"可跳过 + 记住 done"对冲。
- **[stage 与角色/布局漂移]** 若 `provision` 半失败（部分包装上、专家没选），stage 仍可能停在 `role_answered` → 用既有 `roleDrift` 探针继续暴露双存储不一致，不新增语义。
- **[首选班组在部署里不可用]** 自托管无市场 → 引导落到"暂不可用"，不得卡死；desktop 离线走 bundle。
- **[e2e 改写面]** `e2e/onboarding.spec.js`、`e2e/intent-onboarding.spec.js` 断言依赖旧三步 tour 与"问卷 vs 门"位置，需按新时序重写。

## Migration Plan

1. 服务端：profile 读加 `stage`（缺省 null）；新增 `POST /migrate`、`POST /stage`；`answers`/`provision` 顺带推进。
2. 客户端：`ChatWelcome`/`ChatPage` 改为按 stage 分支；移除对 `localStorage` 决定首启的判断（保留键仅为迁移读取）。
3. 引导重写：`OnboardingTour` → 单步成果引导（装首选班组），帮助重放改为重现该步。
4. 埋点：迁移时写 JSONL。
5. 测试：按新时序改两份 e2e，新增 stage 机、迁移幂等、排他渲染、埋点的断言。
6. 回滚：stage 是 profile 的增量字段，旧客户端忽略它即可；服务端新端点无破坏性，回滚 = 前端回到按旧标记渲染，profile 里的 stage 留存不碍事。

## Open Questions

- 埋点文件的轮转/保留策略（多大截断、按天切）——可在实现时定，不影响 spec 与任务拆分。
- 帮助中心 quick-start tab 的静态文案如何改写以贴合"装首选班组"新叙事——内容细调，实现时定。
