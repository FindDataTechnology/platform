# Tasks

## 1. 服务端阶段机核心（server/onboarding.js）

- [x] 1.1 profile 读写加入 `stage` 字段：`readIntent` 返回 `stage`（缺省 `null`），`writeIntent` 合并保留。验证：`test/onboarding-stage.test.mjs` 断言写读一致、旧文档读 `null`。
- [x] 1.2 `deriveStage(intent, { legacyTourDone })` 纯函数（D1 迁移表）。验证：单测覆盖四分支。
- [x] 1.3 `advanceStage(current, to)` 只前进（含跳态）、拒绝回退、同值幂等。验证：单测 `new→done` 通过、`done→new` 拒绝、同值幂等。

## 2. 服务端路由（server/routes/onboarding.js）

- [x] 2.1 `GET /api/onboarding/profile` 增 `stage`（未迁移回 `null`）。验证：`scripts/test-intent-onboarding.mjs` 断言。
- [x] 2.2 `POST /api/onboarding/migrate`（幂等，legacyTourDone→deriveStage，env-preset→done）。验证：连调两次第二次 `migrated:false`。
- [x] 2.3 `POST /api/onboarding/stage`（前向 200、回退 400 且不写）。验证：路由测试。
- [x] 2.4 `POST /answers` 推进 stage：真答→`role_answered`；`skipped`/`wantsTeam`→`provisioned`；写失败不推进。验证：路由测试三分支。
- [x] 2.5 `POST /provision` → `provisioned`。验证：路由测试。

## 3. 阶段埋点

- [x] 3.1 `recordStageEvent` append JSONL，无 dataDir 静默、写失败仅告警。验证：单测（写一行可 parse / 空 dataDir / 不可写目录不抛）。
- [x] 3.2 各落点调用：migrate / stage(req.source) / answers(answer|skip|team) / provision(activate)。验证：代码审阅 + 单测覆盖写入原语。

## 4. 客户端按 stage 渲染（web/src）

- [x] 4.1 `ChatPage` 删除 `tourDone()` 首启逻辑；首启由 ChatWelcome 的 stage 驱动。验证：`grep tourDone` 无残留，tsc 通过。
- [x] 4.2 `useOnboardingStage`：读 profile，`stage===null` 时惰性 `POST /migrate`（带两个 legacy 标记）。验证：代码审阅 + tsc。
- [x] 4.3 `ChatWelcome` 按 stage 分支；三者互斥；replay 显式压过问卷（单一前景面）。验证：tsc + 逻辑审阅。
- [x] 4.4 造团队门移到建议提问卡之下，确认/成果引导可见时隐藏。验证：e2e `intent-onboarding.spec` DOM 顺序断言（`prompts-first`）。

## 5. 首个成果引导重写（OnboardingTour → FirstResultGuidance）

- [x] 5.1 移除三步 coach-mark/环圈；单步卡片（STARTER_TEAMS preferred、安装、跳过、Escape）。验证：旧 `OnboardingTour.tsx` 删除；e2e 断言 `tour-card`/`tour-ring` 为 0。
- [x] 5.2 安装走既有 `subscribePack`+`installPack`（点击即确认，处理 script-confirm-required）；失败/不可达明示且可关；完成 navigate 成果面。验证：类型审阅 + 手动路径核对。
- [x] 5.3 完成/跳过调 `POST /stage {to:"done"}`；不再写 localStorage done。验证：`grep markTourDone` 无残留。

## 6. 帮助中心重放

- [x] 6.1 `HelpDialog` replay 改为派发 `onboarding:replay`（不写 stage、不回退）；ChatWelcome 重现引导步（replay 模式不改 stage）。验证：e2e replay 断言。

## 7. 桌面本地机群步

- [x] 7.1 桌面步挂在成果引导之后（预检空舰队、装预置 bundle、可跳过、独立于 stage）。验证：代码审阅（IS_DESKTOP 分支）；浏览器不出现。

## 8. 测试与验收

- [x] 8.1 改写 `e2e/onboarding.spec.js`：旧三步 tour → 退役断言（tour 永不渲染）+ 抑制态无引导。验证：本地仅语法检查；绿由 CI 判。
- [x] 8.2 改写 `e2e/intent-onboarding.spec.js`：改用 `pinLocaleOnly`（真实 stage），门在 prompt 之下，skip→引导→done，隔离 server+cookie。验证：本地仅语法；绿由 CI 判。
- [x] 8.3 新增验证：迁移幂等 / stage 只前进 / answers·provision 推进 / 埋点原语（`test/onboarding-stage.test.mjs` 6 项 + `scripts/test-intent-onboarding.mjs` 追加 5 项）。本地 `node --test` 全绿。
- [x] 8.4 本机 8GB 纪律：仅跑受影响单文件（`node --test test/onboarding-stage.test.mjs`、`node --test scripts/test-intent-onboarding.mjs`、`tsc --noEmit`、`check-locales`、`openspec validate`、biome 单文件）；全量/Playwright 交 CI。

## Workflow follow-up

- 归档前跑 `openspec validate unify-first-run-onboarding` 与 `openspec validate --all`，按 `openspec-archive-*` 流程 sync 后 archive。
- e2e 两份 spec 需在 CI 跑绿后归档（本机不跑 Playwright）。
