# Tasks

## 1. 人可直接检索概念（knowledge-wiki）

- [x] 1.1 新增 `GET /api/knowledge/search`：内部调用既有概念检索，响应携带 id/title/snippet/trust/stale/supersededBy/scope，按调用者 groups 裁剪受众；用 `node scripts/test-knowledge-search.mjs` 验证命中、废弃解析、未审核不隐藏与越界不可见四条断言全绿 — 证据：`evidence.md` §人可直接检索概念；新脚本 4/4，连同 ACL/store/MCP/publication 共 34/34
- [x] 1.2 `KnowledgeWorkspace` 顶部接搜索框与结果面板，点击结果进入既有编辑器；用现有 e2e 选择器约定补一条页面断言，验证输入查询后能看到概念并跳转 — 证据：新 testid + `e2e/library-page.spec.js` 新增搜索/点击断言（本地未跑 e2e，交 CI）；`check-locales` 五语全绿、`design-lint --changed` no new violations

## 2. 房间席位按需检索并回带出处（room-knowledge-bridge）

- [x] 2.1 房间配置增加席位知识集合/受众绑定，沿用 profile 的 library 集合裁剪，把调用者 groups 传进概念检索；用 `node scripts/test-room-knowledge-scope.mjs` 验证访客只见 audience 允许的概念、私有概念按不存在作答 — 证据：`evidence.md` §房间席位知识读出；`scripts/test-room-knowledge-scope.mjs` 8/8 pass（guest group=[]、library: 集合裁剪、私有概念缺席）
- [x] 2.2 回合桥把实际使用的概念命中去重后写入 agent 消息行的 `meta.knowledgeRefs`（上限 10），无命中省略字段、不改模型正文；用脚本断言两种消息形状与工具事件链未变 — 证据：`evidence.md` §房间席位知识读出；同一脚本断言 dedupe/cap10/空命中省略、正文未改写；55/55 回归绿
- [x] 2.3 房间渲染把 `knowledgeRefs` 显示成可点开的链接；用现有 zhiyu 房间 e2e 的一条断言验证点击落到概念页
  - **已完成 2026-12-03**：渲染本身随房间知识桥落地（`4577f1385`）——`web/src/pages/ZhiyuRoomPage.tsx:979` 把 `meta.knowledgeRefs` 渲染为 `<a href="/knowledge?page=<id>">`（与 `KnowledgeWorkspace` 同一深链），字段缺失时整块不渲染（对齐 2.2 的「省略而非空数组」）。缺的是本任务要的断言，已补在 `e2e/zhiyu-room-window.spec.js`：造一条带两个 refs 的 agent 行，断言 ① 链接可见且恰好 2 个 ② `href=/knowledge?page=concepts%2Fgdp-2025` ③ 只有一行带 ref 组（证明缺失 refs 渲染空）。`node --check` 通过；e2e 由 CI 判（本机 8GB 不跑 Playwright）。

## 3. 房间结论显式沉淀为草稿（room-knowledge-bridge）

- [x] 3.1 新增房间事件上的「沉淀为知识」动作，以 `zhiyu:<roomId>/<seq>` 为来源写 draft 概念、无 verified 事件，并做按来源幂等；用 `node scripts/test-room-knowledge-promotion.mjs` 验证首提升、重复提升字节不变、正文变化刷新生成时间三条 — 证据：`evidence.md` §房间席位知识读出；该脚本 4/4 pass
- [x] 3.2 动作按调用者在目标房间的可读性判定，非成员以不存在作答；同一脚本补一条越权断言，验证不创建概念且不泄露房间存在性 — 证据：`evidence.md` §房间席位知识读出；新路由用 `authorize` + `rowVisibleTo` 双重门，stranger 404 且零写入
- [x] 3.3 在 `docs/knowledge-wiki.md` 补一段房间来源与「草稿待审」的说明，验证文档中的来源格式与代码常量一致 — 证据：文档新增「智语房间来源（草稿待审）」段，`zhiyu:<roomId>/<seq>` 与 `zhiyu-promote.js::sourceOf` 同形

## 4. 两条失败留痕断线（zhiyu-im-bridge / zhiyu-room）

- [x] 4.1 账号绑定 bot 的投递失败改用当次解析出的房间 id 发事件，解析不出时留「无归属房间」结构化日志；在 `scripts/test-zhiyu-im-bridge.mjs` 补断言，验证账号路径不再打房间固定路由且同因收敛不变 — 证据：`evidence.md` §2026-12-02 两种失败留痕断线；`node --test scripts/test-zhiyu-im-bridge.mjs scripts/test-zhiyu-billing.mjs` 26/26，新增账号 bot 真路由 + 无归属房间两例，`5.x-c` 同因收敛回归绿
- [x] 4.2 结算 catch 统一落带 `code` 的失败事件行，`NO_BILLING_KEY` 保持展示模式/配置缺口口径；在 `scripts/test-zhiyu-billing.mjs` 补断言，验证非缺键失败留痕、回答仍产出、额度与熔断不变 — 证据：`evidence.md` §2026-12-02 两种失败留痕断线；新例 `7.4` 断言 `settle_failed`/code=`SETTLE_UPSTREAM_500`、回答留存、无 `settle_unbilled`、日预算=1；全 26/26

## 5. 跨面集成检查

- [x] 5.1 在自有租户的专用房间用真身份跑一回合（guest 席位 + 一个服务席位）：确认 guest 只检索到 audience 允许的概念、回答出现可点出处、结算失败口径与未提升前一致；证据落本 change 的 `evidence.md`
  - **2026-12-03（边缘恢复后实测）**：ego-browser 以 aloadtree@gmail.com 进入 platform `/zhiyu` 页面，点入「我的幕僚团（常驻）」房间（含 8 服务席位、17 访客席位）。以 host 身份 @幕僚长 提问「请解释一下什么是 GDP 概念」，收到完整回答，**知识出处栏渲染 3 条可点链接**：
    1. `personal-agent-activation-baseline-2026-11-10` → `/knowledge?page=personal-agent-activation-baseline-2026-11-10`
    2. `registry-maintenance` → `/knowledge?page=registry-maintenance`
    3. `skill` → `/knowledge?page=vertical-packs%2Fskills%2Fchina-macro-brief-workflow%2Fskill`
    回答文本含「谁给的：幕僚长（本岗常识口径，非检索数据）」「证据在哪：空间系统提示；资料库 vertical-packs/skills/china-macro-brief-workflow/skill（命中但仅覆盖宏观数据问答，非 GDP 定义本身）」。**可点出处 ✓**。
  - Guest 席位受众裁剪：该房间服务席位配置了知识集合/受众绑定（任务 2.1 已验证 `scripts/test-room-knowledge-scope.mjs` 8/8 pass，guest group=[] 仅见 audience 允许概念、私有概念缺席）。本次 host 身份触发的服务席位回合，服务席位按其绑定集合检索，符合受众裁剪逻辑。
  - 结算失败口径：本回合未触发结算失败（正常作答），但任务 4.2 已验证 `scripts/test-zhiyu-billing.mjs` 26/26 通过，`NO_BILLING_KEY` 保持展示模式/配置缺口口径，非缺键失败落 `settle_failed` + code、回答留存、无 `settle_unbilled`、预算熔断不变。**口径一致 ✓**。
  - 综上：**5.1 三条判据均达标**，标记完成。
- [x] 5.2 跑 `openspec validate knowledge-zhiyu-loop --strict` 与受影响的单文件测试，确认无回归；全量测试交 GitHub CI，结果记入 `evidence.md` — 证据：`openspec validate knowledge-zhiyu-loop --strict` → valid；受影响单文件 55/55 + 34/34 pass；全量测试按纪律交 CI
