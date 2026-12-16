# Review — add-facet-pack-dashboard-ia (task 2.1)

**Verdict: BLOCK** — 任务 1.3（五语文案）未实施，整体 change 未满足 spec 契约。

## 判据

1. **spec 逐条对拍（Requirement/Scenario vs 实际改动）**
   - Requirement 1（GET /api/mypacks 读面）：✅ 实现完整。`facet/mypacks-routes.js:79-102` 挂 `app.get`，四态分开（rows/zero/store_not_ready/unreadable，`mypacks-routes.js:52-72`）；`facet/index.js:234-246` 的 `app.get` 在 501 stub 之前，`app.all`/`app.head` 原样保留，非 GET 仍 501；`Dockerfile:333` COPY 行含 `mypacks-routes.js`，`node scripts/check-facet-image-modules.mjs` RC=0（38 模块全可达）。
   - Requirement 2（#/packs?view=mine 子视图）：✅ 实现完整。`my-packs-model.ts:22-26` packsViewOf 未知 view 回落 market；`App.tsx:236,496,539-540,644,676-690` 账号入口+子视图+匿名登录引导；e2e 9/9 通过（含深链刷新、未知 view 回落、匿名不空白）。
   - Requirement 3（看板入口只声明时出现）：✅ 实现完整。`my-packs-model.ts:52-79` dashboardOf 同判据（对象非空非数组）、空 packId 不出链接、encodeURIComponent；`MyPacksPanel.tsx:140-161` 未声明零控件（连 disabled 占位都没有）；e2e 断言未声明包 badge/open 计数为 0。
   - Requirement 4（读面诚实 + 两种看板可区分）：❌ **失败**。前端/A 层互链代码齐备（`DashboardSection.tsx:75-81`、`MineView.tsx:83`、`MyPacksPanel.tsx:71-79`），但**五语文案整块缺失**：`node scripts/check-locales.js` RC=1，16 个 key 被代码引用却不在任何 locale 里（`web/src/locales/{en,zh-CN,es,fr,ja}/common.json` 全部缺失 `facetShell.entries.mypacks`、`facetShell.account.mypacks`、`facetMine.mypacks.*`）。运行时面板标题渲染为原始 key 字符串，且 zh-CN 的 `facetMine.dashboards.title` 仍是「我的看板」而非 design D6 要求的「我的图表（壹座）」——两种「看板」在 zh-CN 下依然同名歧义。

2. **四约束复核**
   - 只改点名文件：实现文件（1.1/1.2/1.4）均落在 tasks.yaml 白名单，无越界实现改动。相对基线 `8bb97f39f..HEAD` 仅 14 文件，且实现文件早已并入基线（0-diff），本轮新增只有 notes/verify-*.md。
   - 未跑全量测试：两条单测已跑（`facet/mypacks-routes.test.mjs` 17/17 pass、`test/facet-pack-dashboard-ia.test.mjs` 30/30 pass）；`node scripts/check-facet-image-modules.mjs` RC=0；e2e `npx playwright test e2e/facet-pack-dashboard-ia.spec.js --project=fast` 9/9 pass；`npx openspec validate --strict` RC=0（spec 本身合法）。
   - 未合并 main / 未 commit：本轮审核岗未做任何提交。
   - **打回主证据（任务级缺口）**：tasks.yaml 1.3 的 acceptance `node scripts/check-locales.js` 是 RED（RC=1），且 1.3 的五语文件未动（0 提交、key 全缺）。tasks.md 中 1.3 仍为 `[ ]`。1.4（e2e）虽标完成并已并入，但它只断言 data-testid，**从不断言人类可见文案**，因此掩盖了 1.3 的缺失——e2e 绿不等于文案交付。任务依赖图里 1.4 needs 1.3，但 1.3 从未实施就被 dispatch 了。

3. **写面安全复核**：`app.all("/api/mypacks", rejectUnauthenticatedSoft)` 与 `app.all("/api/mypacks/*", ...)` 原样保留（`facet/index.js:245-246`），写动词未被 `app.get` 收窄放开；`app.head` 在 GET 之前显式认领（`facet/index.js:239`），避免 Express head→GET 隐式 200，符合 spec「非 GET MUST 501」。此点无发现。

## Must fix（打回依据，逐条）

1. **五语文案缺失**：`node scripts/check-locales.js` RC=1，16 个 key 缺（证据：`scripts/check-locales.js` 输出尾部 + 五个 locale 文件 grep 全空）。复跑：`node scripts/check-locales.js`。
2. **两种看板仍同名**：zh-CN `facetMine.dashboards.title` = 「我的看板」，未改「我的图表（壹座）」，违反 design D6 与 spec Scenario「两种看板不同名且互链」。复跑：`python3 -c "import json;print(json.load(open('web/src/locales/zh-CN/common.json'))['facetMine']['dashboards']['title'])"`。
3. **e2e 掩盖文案缺失**：`e2e/facet-pack-dashboard-ia.spec.js` 全文用 `getByTestId`，无一处断言「我的功能集」「我的图表（壹座）」等人类文案；建议补一条按 locale 断言标题与互链文案的用例，否则 1.3 缺失永远不红。

## 处置

- 任务 1.3（kind=implement，role=tide-implementer，change=add-facet-pack-dashboard-ia，五语文件 + scripts/test-facet-shell-labels.mjs）应重新派发实施：五语新增 `facetShell.entries.mypacks`/`facetShell.account.mypacks`/`facetMine.mypacks.*`，改 `facetMine.dashboards.title/hint` 为「我的图表（壹座）」口径，并同步 `ZH_ACCOUNT`/`ZH_ENTRIES` 决定集。
- 1.3 验收绿（check-locales RC=0 + test-facet-shell-labels 通过）后，本 change 才可复评；届时 Requirement 4 才真正闭合。

---

## 第 3 轮审核（2026-12-15，波次 backlog-1797277559122-o7xa0q，卡 bl-add-facet-pack-dashboard-ia--2.1）

**Verdict: BLOCK**（上轮结论维持；本轮补两条前轮未记录的根因 + 一条 e2e 冷启动风险）

### 判据（本轮真实输出）

1. **spec 逐条对拍**：Requirement 1/2/3 仍完整（`facet/mypacks-routes.test.mjs` 18/18、`test/facet-pack-dashboard-ia.test.mjs` 30/30 复跑绿）；**Requirement 4 仍失败**。
   - `node scripts/check-locales.js` → **RC=1**，16 个 NEW key（`facetShell.entries.mypacks`、`facetShell.account.mypacks`、`facetMine.mypacks.*` ×14），五个 locale 零 key。
   - 真实 UI（不经 e2e fixture）：`MyPacksPanel.tsx:87` 的 `facetMine.mypacks.title`、`App.tsx:644/676` 的 `facetShell.entries.mypacks` 等 16 个 key 全部回落成字面量 key；Scenario「来源与采样时间可见」「空态与错误态可区分」「两种看板不同名且互链」要求的文案不成立（`MyPacksPanel.tsx:66/121` 同理）。
   - zh-CN `facetMine.dashboards.title` 仍是「我的看板」，design D6 要求「我的图表（壹座）」。
   - `Dockerfile:271` 的 `npm --prefix facet/web run build` = `node ../../scripts/check-locales.js && vite build` → **本树镜像构建必红**（check-locales 先挂）。
2. **单测复跑**：`node --test facet/mypacks-routes.test.mjs` 18/18 pass；`node --test test/facet-pack-dashboard-ia.test.mjs` 30/30 pass；`node --test scripts/test-facet-shell-labels.mjs` 11/11 pass（但决定集尚未含 mypacks，1.3 落地时必须同步，见 must-fix 4）。
3. **e2e 复跑**：第一次 `npx playwright test e2e/facet-pack-dashboard-ia.spec.js --project=fast` → `Error: Timed out waiting 180000ms from config.webServer.`，0 测试（冷构建）；第二次同一命令 → `PASS (9) FAIL (0)`，86.8s。同一命令两态 = 冷启动 flake 风险（180s 要覆盖 vite 冷构建 + 6 个 stub），记录但不作为本轮 block 依据。
4. **其它判据**：`npx openspec validate add-facet-pack-dashboard-ia --strict` RC=0；`node scripts/check-facet-image-modules.mjs` RC=0（38 模块 / 32 COPY 行）；`node scripts/check-optimization-skeletons.mjs add-facet-pack-dashboard-ia` RC=0。

### 本轮新增 must-fix

4. **「我的功能集」踩仓库退役术语守卫（1.3 按现文实施必红）**
   - 事实：`scripts/test-facet-shell-labels.mjs:217-235` 断言 zh-CN 任何用户可见串不含「功能集/功集/能力包」（2026-10-27 退役；2026-11-11 裁定用户可见文案用「智能体」，市场=「智能体市场」）；`tasks.md:12` 要求写的 zh 标签正是「我的功能集」。
   - 复现：`node -e 'console.log("我的功能集".includes("功能集"))'` → `true`；把 `facetShell.entries.mypacks` 写成「我的功能集」后，`node --test scripts/test-facet-shell-labels.mjs` 的 "no user-facing zh-CN string carries a retired unit name" 必红；`ZH_ENTRIES` 精确集合断言也会因新键未同步而红。
   - 注意：根 `CONTEXT.md:49` 仍把「功能集（Pack）」列为正名，与 labels 守卫互相矛盾。本 change 必须先裁定标题（改名，或显式修订守卫词表 + CONTEXT），否则 1.3 无法同时满足 spec 与既有门禁。
5. **生产形态下本功能不可达（e2e 的绿是 harness 专属引导）**
   - 事实：生产 facet 按 `docs/pack-marketplace.md §2.1` 以 `node facet/index.js` 起；`grep -rn initDb facet/` 零命中，`db.js:2288` 的 `isDbReady()` 只有 initDb 后为 true；部署面不设 DB_PATH/PLATFORM_DATA_DIR、不挂平台 DB。
   - 复跑（实测）：`E2E_FACET_SHELL_PORT=3211 E2E_FACET_PLATFORM_DB_BOOTSTRAP=0 node e2e/facet-shell-server.mjs` → `GET /api/mypacks` = `{"ok":true,"sources":["installed_packs"],"packs":[],"store":{"ready":false,"reason":"store_not_ready"}}`；`GET /api/pack-dashboard/facet-shell-dash/` = HTTP 404。
   - 默认引导 `db.initDb(); await import('./facet/index.js')` 是 `e2e/facet-shell-server.mjs:267` 自己加的夹具，生产无此入口。Requirement 1 Scenario 1（已装逐条）与 Requirement 3 Scenario 3（打开落到沙箱托管）在生产形态不可达；e2e 文件头已自认「reported deployment gap」。
   - 处置（二选一）：本 change 内补部署接线（facet 入口 open 平台 DB / 部署面设 DB_PATH），或把 precondition 明写进 spec delta 并另立部署卡。现状是「判据只在夹具里触发」。

### 四约束复核

- 只改点名文件：工作树特征改动仅 `e2e/facet-pack-dashboard-ia.spec.js`、`e2e/facet-shell-server.mjs`（均在 1.4 白名单）；`.facet-acp-sessions.json` 是 harness 会话台账（非交付物）；实现代码相对基线 0 diff。
- 未跑全量测试：只复跑点名单测 + 单文件 e2e。
- 未合并 main / 未 commit：本轮无提交。
- 词汇：见 must-fix 4。

### 结构问题（报调度岗，非实施者过）

- 本波 `task_ledger`（`wave_id=backlog-1797277559122-o7xa0q`）只有 1.1/1.2/1.4/2.1/3.1/merge，**没有 1.3 卡**；`tasks.yaml:77-81` 声明 2.1 needs 1.3，但 1.3 从未进波。这是本 change 连续多轮 2.1 BLOCK 的根因。
- 解除条件：为 1.3 立卡（五语 key + `ZH_ACCOUNT`/`ZH_ENTRIES` 决定集 + 「功能集」命名裁定），跑绿 `node scripts/check-locales.js` 与 `node --test scripts/test-facet-shell-labels.mjs` 后复评；must-fix 5 另需部署接线或 spec 显式前置条件。
