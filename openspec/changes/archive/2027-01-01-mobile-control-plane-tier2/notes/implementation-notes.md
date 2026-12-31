# mobile-control-plane-tier2 — 实施记录

基线：`1869d9f3fb4658e0e071b6170930d6154c2b6129`（分支 `tide/mobile-tier2`）
工作树：`/Users/chengsishi/finddata/mobile-wt-tier2`
未执行 build（8GB 本机约束；产物闸由 CI 构建后跑），未 commit（Tide 门后统一提交）。

## 改动文件

### 新增
- `miniapp/src/pages/legal/legal-doc.ts` — 协议/隐私正文纯模型：与桌面 `legal.*` 占位同源、三态判定、端点响应归一化与诚实失败文案。
- `miniapp/src/pages/legal/terms/index.tsx` — 用户协议只读页（`data-page-state` 三态；失败态带重试，44px 命中区；`PageHeader` 默认 `safeBack`）。
- `miniapp/src/pages/legal/privacy/index.tsx` — 隐私政策只读页（同上）。
- `miniapp/src/pages/ability-detail/index.tsx` — 小程序能力详情：`fetchAbilities` / `groupAbilitiesByDomain` / `isControlPlaneUnavailable` / `isControlPlaneAbsent`；按 `abilityId` 查条目，未知 id 只出现一次「未找到该能力」字面量。
- `app/src/lib/ability-detail-model.ts` — 能力详情纯模型（`findAbilityById` / `abilityStatus` / `resolveAbilityDetail`），node --test 可直接 import。
- `app/src/app/ability-detail.tsx` — 原生能力详情：`useThemedStyles(makeStyles)` + `appSafeBack` + 内核四件；无 id 给能力选择列表，未知 id 走 `abilityDetail.missing`。
- `app/src/lib/legal-doc.ts` — 原生 legal 路由/文案键登记表。
- `app/src/app/legal/terms.tsx` / `app/src/app/legal/privacy.tsx` — 原生协议/隐私只读页（分类表 app 端 ref `/legal/terms`、`/legal/privacy` 必须有真实页面，不能填假 ref）。
- `test/mobile-control-plane-tier2.test.mjs` — 9 条回归，含三类负例（503≠404、未知 id、注册≠可达）与协议/隐私三态负例。
- `openspec/changes/mobile-control-plane-tier2/notes/*` — 本次命令真实输出。

### 修改
- `miniapp/src/app.config.ts` — 主包 `pages[]` 注册 `pages/legal/terms/index`、`pages/legal/privacy/index`、`pages/ability-detail/index`。
- `scripts/verify-miniapp-zhiyu-pages.mjs` — `PAGES`、`MARKERS`、`CORE_ROUTES` 登记三页（后两者导出以便测试对拍）。
- `miniapp/src/pages/control/index.tsx` — 控制面「能力」每行加详情入口（`navigateTo({ url: \`/pages/ability-detail/index?abilityId=...\` })`）；底部下钻区加用户协议、隐私政策入口。
- `app/src/app/(tabs)/resources.tsx` — 资源页直达 `/ability-detail`、`/legal/terms`、`/legal/privacy`。
- `app/src/app/abilities-board.tsx` — 能力组合每域下挂能力条目，按真实 `abilityId` 下钻 `/ability-detail`。
- `packages/core/src/lib/mobile-back.ts` — 两端登记新页栈空父级（miniapp 三页→`pages/control/index`；app `ability-detail`→`control`、`legal/terms` / `legal/privacy`→`resources`）。
- `scripts/mobile-parity-classification.json` — `/legal/terms`、`/legal/privacy`、`/abilities/:abilityId` 的 miniapp/app 均改「已有」并填真实 ref。
- `app/src/i18n/zh-CN.json` / `en.json` — 新增 `abilityDetail.*`、`legal.*` 文案键。
- `scripts/test-miniapp-gates.mjs` — `CORE` 镜像补齐 tier1/tier2 主包白名单（原基线就漏了 `tide` / `abilities-board`，本改动新增三页后一并补齐，使 `scripts/test-miniapp-gates.mjs` 转绿）。
- `openspec/changes/mobile-control-plane-tier2/tasks.md` — 勾选。

## 判据与真实输出

### 1) acceptance（主判据）
命令：`node openspec/changes/mobile-control-plane-tier2/acceptance/mobile-control-plane-tier2.mjs`
退出码 0，输出见 `notes/acceptance-output.txt`：
```
PASS /legal/terms、/legal/privacy、/abilities/:abilityId 四端分类=已有
PASS 四页存在、三态与内核调用齐全
PASS 两端注册、真实入站导航与返回父级齐全
PASS 负例：503 语义 / 未知 id 失败态 / 三态契约均判红
PASS 三端对账门
PASS test/mobile-*.test.mjs
mobile-control-plane-tier2: ALL PASS
```

### 2) 单文件测试（新用例）
命令：`node --test test/mobile-control-plane-tier2.test.mjs`
退出码 0：`tests 9 / pass 9 / fail 0`（输出见 `notes/tier2-test-output.txt`）。
覆盖三类负例：
- 503≠404：`abilityAuditProblems` 对真源码 0 problem；把 `isControlPlaneUnavailable(e)` 换成 `isControlPlaneAbsent(e)` 后判红。
- 未知 id：`resolveAbilityDetail({abilityId:"nope", rows})` → `state=missing, ability=null`；小程序页把「未找到该能力」替换成「暂无数据」后 audit 判红。
- 注册≠可达：`parseMiniappConfig` / `parseAppRoutes` / `CORE_ROUTES` / `PAGES` 均有登记，且 `scanSource` 证明控制面有真实 `navigateTo` 指向三页、资源页有 `"/ability-detail"` 等真实入口；拆掉入口即判红。

### 3) 受影响既有测试
- `node --test test/mobile-*.test.mjs` → `tests 224 / pass 224 / fail 0`（见 `notes/mobile-tests-output.txt`）
- `node --test scripts/test-miniapp-gates.mjs` → `tests 11 / pass 11 / fail 0`（见 `notes/miniapp-gate-tests-output.txt`）
- `node scripts/mobile-parity-gate.mjs --out evidence/mobile-audit/out` → 退出码 0，`miniapp pages=66 app routes=19 classified=48 unclassified=0 verdict=pass`（见 `notes/parity-gate-output.txt`）

### 4) 小程序可达性（产物闸说明）
任务规则禁止在本机构建（8GB，CI 是裁判），因此**没有**运行 `node scripts/verify-miniapp-zhiyu-pages.mjs` 的构建模式（它会先跑 `npm run build:weapp`；`miniapp/dist` 是基线的 63 页旧产物，`--no-build` 会因产物滞后误报，不能作为本轮判据）。
替代证据：用该脚本导出的同一套纯函数（`scanSource` / `buildRouteGraph` / `unreachableFrom` + `parseMiniappConfig` / `PAGESETS`）在**真实源码**上跑路由图：
`totalRoutes=66 (main 18 / sub 48), dead=[]`，`coreRoutes=18, pages=5`（见 `notes/miniapp-source-reachability-output.txt`）。
注：tasks 文字写「65 页」，实际注册数是 **66**（基线 63 + 本批 3；基线 15 主包 + 48 分包 = 63），以真实清单为准。
产物级检查（`dist/app.json` + 每页 `js/json/wxml` + marker 落包）由 CI `build:weapp` 后由 `verify-miniapp-zhiyu-pages.mjs` 判。

### 5) 静态检查
- `node_modules/.bin/biome check`（全部 18 个改动/新增文件，含 JSON 与 mjs）→ `Checked 18 files in 72ms. No fixes applied`，退出码 0（曾报 2 条 `useExhaustiveDependencies`，已在 miniapp terms/privacy 两页加 `biome-ignore` 说明后复跑通过）。
- `miniapp`：`./node_modules/.bin/tsc --noEmit` → 退出码 0（无输出）。`app` 本机未安装 `app/node_modules`（无 `tsc` 二进制），未跑原生 typecheck，由 CI 判。

## 口径备注
- 桌面 `/legal/terms`、`/legal/privacy` 当前是占位页（`web/src/locales/zh-CN/common.json` 的 `legal.*`，文案待法务出）。移动端两页读同一份占位文案，不编造任何条款；正文域内提供 `normalizeLegalResponse` / `loadLegalDocument` seam：端点非 2xx 或正文为空 → `null` / 抛错 → 页面 `data-page-state="error"` 失败态 + 重试，不空白。
- 能力详情展示来自 `fetchAbilities` 归一化的结构/版本/状态/说明（`description` 为空时显示「没有登记说明」）；`groupAbilitiesByDomain` 只用来算所属域与同域数量，不造假字段。
