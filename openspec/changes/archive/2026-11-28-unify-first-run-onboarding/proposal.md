# Proposal

## Why

壹座首屏对新人**同时**叠了四套互不知情的新手引导：意图问卷（`IntentOnboarding`）、造团队门（`TeamBuildingDoor`）、助手选择器、以及锚在导航上的三步 coach-mark（`OnboardingTour`）。前两者问的是同一件事的两种说法，答案还会互相覆盖；tour 教的是"按钮在哪"而非价值；三处完成标记（两条 `localStorage` + 服务端 `needsQuestionnaire`）各存各的，换设备/回访时行为不一致；全程零埋点——所以"优化新手引导"今天没有判据。

面向非技术用户（`onboarding-guidance` 自述的受众）时，这是能在一次首屏里塞进的最密的一屏。问题不是"问得太多"，而是**没有时序**：四套引导共时出现、各自独立存状态。

## What Changes

- 引入**每用户一份的服务端首启状态机**（`new → role_answered → provisioned → done`），跨设备一致，取代今天三个互不相干的布尔/标记。
- **排他时序**：每个阶段客户端只渲染一套引导面；其余延后或隐藏。问卷只在 `new`，配置确认只在 `role_answered`，首个成果引导只在 `provisioned`。
- 造团队门从"和问卷抢位的第二问"降级为 `new` 阶段内**不占位的次级入口**，不再与问卷正面冲突。
- **tour 重写**：从"指着导航教点按钮"改为"带你做出一件真成果"——引导新人装上**首选官方班组**（`STARTER_TEAMS` 里已有的真内容）并落到它的第一个成果面（班组 agent 进入选择器 / 打开它的看板），而不是教按钮位置。帮助中心的"重放"保留。**不**去新写按角色的欢迎提示内容——`recipes.ts` 的 `prompts` 是保留字段、客户端内容模块已是空壳，激活它属专门的内容工程，留待后续单独 change。
- **阶段迁移埋点**：状态机在服务端，每次阶段迁移记一条，让"引导有没有效果"第一次可判。
- **老用户迁移**：把现有三处标记映射到状态机的阶段（规则在 design 定死），避免老用户被重新弹引导。
- **BREAKING**（客户端契约）：`localStorage` 的 `onboarding.tour.done` / `onboarding.tour.desktop.done` 与 `/api/onboarding/profile` 的 `needsQuestionnaire` 布尔被阶段字段取代；客户端改为读阶段决定渲染。

## Capabilities

### New Capabilities
- `first-run-onboarding`: 首启的单一状态机——跨设备持久化的阶段、每阶段唯一引导面的排他时序、老标记迁移规则、以及阶段迁移埋点。这是 durable 系统行为，后续装/改引导都挂在这条状态机上。

### Modified Capabilities
- `intent-onboarding`: 问卷成为 `new` 阶段的唯一面（而非独立"是否要问"的布尔）；profile 增加阶段字段；答题/跳过后推进阶段。
- `onboarding-guidance`: 三步导航 coach-mark 被"装首选班组、看它跑出一轮"的单步引导取代（重放契约保留，桌面本地机群步不动）。
- `chat-welcome-state`: 首屏按阶段只挂一套引导面；造团队门降为不占位的次级入口。

## Impact

- 前端：`web/src/components/ChatWelcome.tsx`、`IntentOnboarding.tsx`、`TeamBuildingDoor.tsx`、`OnboardingTour.tsx`、`web/src/pages/ChatPage.tsx`、`web/src/lib/packGuides.ts`、i18n 五语 `locales/*/common.json`。
- 服务端：`server/routes/onboarding.js`、`server/onboarding.js`、新增/扩展阶段读写；`packages/core/src/lib/recipes.ts`（`prompts` 首次被消费）。
- 数据：用户 cell store 内的 profile 文档加阶段字段；迁移读旧标记。
- 测试：`e2e/onboarding.spec.js`、`e2e/intent-onboarding.spec.js` 需按新时序改写；新增阶段机与埋点的断言。
- 非目标：桌面第④步"跑本地机群"引导的重写不在本单（独立线，涉及真实集群产物）。
