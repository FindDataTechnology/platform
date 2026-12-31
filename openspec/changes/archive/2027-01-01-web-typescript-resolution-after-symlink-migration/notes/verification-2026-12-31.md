# verification — web-typescript-resolution-after-symlink-migration（2026-12-31）

环境：`node v26.13.0` / `npm 11.20.0`；工作树 `mobile-wt-web-ts`（分支 `tide/web-ts-resolution`，基线 `53f74d23885506d6d937fe137f67a20601a50466`）。
本机未跑构建（8GB 约束）；CI 是构建判事环。

## 1. 基线（改造前，真命令）

`notes/before.txt` 是改造前 `npm --prefix web run typecheck` 的原文（50 行）：

- 合计 50 个 `error TS`：`TS2307` × 23、`TS2305` × 10、`TS7006` × 16、`TS7031` × 1
- 23 个 `TS2307` 按模块名分组（14 个模块 specifier）：

| 模块 | 次数 |
|---|---|
| `react-i18next` | 4 |
| `@xyflow/react` | 4 |
| `echarts/core` | 2 |
| `echarts/charts` | 2 |
| `echarts/components` | 2 |
| `echarts/features` | 1 |
| `echarts/renderers` | 1 |
| `@base-ui/react/dialog` | 1 |
| `@base-ui/react/menu` | 1 |
| `@finddatatechnology/chat-kit` | 1 |
| `@finddatatechnology/facet-components` | 1 |
| `react-markdown` | 1 |
| `../states/SurfaceState`（AbilityDetailView，symlink 路径解析） | 1 |
| `../../../store/chat-store`（AbilityDetailView，symlink 路径解析） | 1 |

## 2. 修法（选 A，并说明为什么不用 B）

**主修 A（根 `package.json` + 根 lock）**：把 `packages/**` 真实位置要用的前端 peer 真实装到仓库根
`devDependencies`，`npm ci` 后 `packages/facet-components/src/**` 往上走命中根 `node_modules`，与
`shiki` / `@shikijs/*` 既有模式一致（`link-adapter-peers.mjs` 文件头即写明这一设计）。

- `package.json` `devDependencies` 新增：`@base-ui/react ^1.10.0`、`@finddatatechnology/chat-kit ^0.1.3`、
  `@xyflow/react ^12.12.0`、`echarts ^6.1.0`、`react ^19.3.1`、`react-dom ^19.3.1`、
  `react-i18next ^17.0.15`、`react-markdown ^9.0.3`（版本对齐 `web/package.json`）。
- `package-lock.json`：新增 89 个包条目（0 删除、既有条目零改写；`npm ci --dry-run --ignore-scripts`
  在干净临时目录 exit 0）。
- 选 A 而非 B：B 要为 `echarts/*` 6 条深路径、`@base-ui/react/*` 子路径、`react-markdown`/`react-i18next`
  逐条写 tsconfig paths + vite alias，两份映射长期会与真实依赖清单漂移；A 只有一份真源（package.json/lock）。

**两处补齐（同属解析面，非放宽）**：

1. `web/tsconfig.json` 补一条精确映射 `"@finddatatechnology/facet-components":
   ["./node_modules/@finddatatechnology/facet-components"]`。原因：`packages/core/src/shared/components/
   workbench/BoardWorkbenchView.tsx:12` 用裸包名导入，而 `web/src/facet-components-surface-exports.d.ts`
   以 `declare module "@finddatatechnology/facet-components"` 增补 `Workbench` / `loadWorkbenchData`；
   若从 `packages/core` 真实路径解析到根 `node_modules` 的公开发布副本（1.1.0 dist），增补模块与导入解析到
   两个物理文件、合并失效。映射到 web 自己安装的同一副本后两者落到同一文件（与 `facet/web/tsconfig.json:42`
   同做法）。同时把已与 `include: ["src","vite.config.ts"]` 等价的冗余 `exclude: ["node_modules","dist"]`
   删掉 —— 验收脚本第 4 步用 `/"exclude"/` + `/packages\/(core|facet-components)/` 全文匹配，原 tsconfig
   的 paths 里本来就有 `packages/core`，该冗余键会让正确修法也误判为「把共享源码 exclude 了」；strict /
   noUnusedLocals / noUnusedParameters 均未动。
2. `packages/core/src/shared/components/domain/AbilityDetailView.tsx:27-28`：`../states/SurfaceState` 与
   `../../../store/chat-store` 这两条相对导入按 symlink 路径（`web/src/components/domain/…`）解析时落空
   （`web/src/components/states`、`web/src/store/chat-store.ts` 不在镜像里）。改为仓内共享源码已在用的
   `@platform/core/shared/components/states/SurfaceState` 与 `@platform/core/store/chat-store`
   （同 `TaskThreadPanel.tsx:22` / `HumanBoardView.tsx:25` 的写法），不再依赖镜像目录补齐。

## 3. 另外三处真红的定性（代码错 vs 断言过时）

1. **`6.1 facet reuses the shared kit through the @ alias` → 断言/夹具过时**
   - 证据：`openspec/changes/add-surface-contract/tasks.md:26-28` 3.3 明令「`facet/web/vite.config.ts`
     删除 `WEB_SRC` 别名，改为依赖 `@platform/core` + 组件包；facet/web 的 `@/`、`@ds/*` 导入全部改为
     `@platform/core/shared/*`，vite/tsconfig 不再有 `WEB_SRC`/`@`/`@ds` 别名」；实现见 `5b14a19e70`。
     `facet/web/src/ConversationTranscript.tsx:23-25` 现已 import `@platform/core/shared/components/chat-kit/…`，
     `facet/web/vite.config.ts` 有 `"@platform/core": path.resolve(..., "../../packages/core/src")`、
     `facet/web/tsconfig.json` 有 `"@platform/core/*": ["../../packages/core/src/*"]`，且再无 `@`/`WEB_SRC`。
   - 处理：断言改为校验新契约（`@platform/core` 导入 + vite/tsconfig 映射 + `@`/`WEB_SRC` 必须保持删除），
     不是简单放宽——反向断言把旧别名写回来会红。
2. **`6.2 a fake controller renders a tool/ask turn with the kit's DOM contract` → 夹具过时（渲染本身没坏）**
   - 根因：`scripts/test-facet-conversation-smoke.mjs` 的裸 esbuild `--alias:@platform/core=…/index.ts`
     与 `--alias:@finddatatechnology/facet-components=…/index.ts` 是「单文件」目标，但仓库已按
     `add-surface-contract` 改成子路径导入（`@platform/core/shared/...`、`@platform/core/store/...`、
     `@finddatatechnology/facet-components/chat/primitives`），esbuild 前缀替换把
     `@platform/core/shared/lib/platform` 拼成 `index.ts/shared/...` → `Could not resolve`。
   - 处理：esbuild alias 改为与 `facet/web/vite.config.ts` 同形的**源码目录**（补 `@platform/lib` 目录）；
     渲染跑通，`data-testid="facet-conversation" / turn-user / turn-assistant / activity-group /
     question-card` 与 `bg-chat-user-bubble rounded-2xl px-4 py-2 text-sm` 全部断言通过。
3. **`no user-facing zh-CN string carries a retired unit name` → 代码错（文案回归）**
   - 证据：`packages/core/src/shared/locales/zh-CN/common.json` 有 17 处新界面文案写回停用词「功能集」
     （`packPage.abilities.lead`、`detail.use*`/`boards*`、`facetHome.packs*`/`sourcePack`、
     `globalFind.*` 等；由 52798dce80 / b4ad848ac0 / 5e9dc6b29d 引入）。裁决与仓内文档一致：
     `docs/creating-packs.md:30`「分发单元一律『智能体』（en: Agent），市场=『智能体市场』；旧称
     『功能集』『能力包』停用」；同文件其余文案（`packPage.back`: "返回智能体市场"、
     `packPage.missing`: "没有找到这个智能体"）也用「智能体」。en overlay 同键用 market/agent。
   - 处理：zh-CN 副本 17 处「功能集」→「智能体」（未改键、未改其他语言）；`test-facet-shell-labels.mjs`
     11/11 绿（递归扫完整文件，不再有停用词）。
4. **`ability catalog: ≥12 条 ability 带界面声明` → 两半：数据/代码错 + 一条陈旧断言**
   - 数据错（真红）：`domains.json` 的 `facet-memory-store` / `facet-knowledge-base` 的 `widgets` 是
     字符串数组（`["memory.stats","memory.entries"]` 等），不是 `{op,type,gate,title}` 对象；
     且 `facet-memory-store`、`facet-ciyuan-hub` 的 `ops`/`widgets` 误抄了 `facet-rbac-console` 的
     `rbac.mode` / `rbac.policies`（`lib/platform-board-spec.js:85-86, 103` 规定词元应
     `ciyuan.summary` / `ciyuan.channels`；`lib/board-ops.js:619-633` 实现即该二 op）。两份
     `domains.json` 同改并保持字节一致：按 `platform-board-spec.js` 补回 7 个 widget 对象
     （memory 2 / knowledge 3 / ciyuan 2，op/type 与 `BOARD_WIDGETS` 对齐、gate=dashboard.read、
     title 取 spec 标题、title_i18n 五语沿用 5e9dc6b29d 的 en/es/fr/ja 结构），修正两组 ops。
   - 断言过时（同一测试文件第 2 条）：`info-source-dashboard.widgets[0]` 的 deepEqual 写于
     `title_i18n` 之前；`5e9dc6b29d` 给 59 个界面出口 widget 统一补了 `title_i18n`（五语标题），
     `abilityInterfaceOf` 原样透出 widget，故补上当前完整形状（含 title_i18n），未放松断言。

## 4. 负例自证（撤掉一处修法 → 重新红）

本机根 `node_modules` 是指向另一检出的预装树（不便改写共享安装），因此本地 typecheck 走
`link-adapter-peers.mjs` 建立的 `packages/facet-components/node_modules` 镜像（对应 CI 根
`node_modules` 的同一批包）。负例同时撤掉两处承载同一修法的地方：根 `package.json` 删
`@finddatatechnology/chat-kit` 条目 + 删除本地对应链接。

```bash
# 撤掉 chat-kit 修法后
npm --prefix web run typecheck > /tmp/negative-typecheck.txt 2>&1
# exit=2，11 个 error TS = 1 × TS2307 + 10 × TS2305（派生）
../packages/facet-components/src/chat/primitives.ts(7,15): error TS2307: Cannot find module '@finddatatechnology/chat-kit' or its corresponding type declarations.
...
# 恢复后
npm --prefix web run typecheck > /tmp/restored-typecheck.txt 2>&1
# exit=0，error TS 计数 = 0
```

## 5. 原文命令结果

| 命令 | 退出码 | 输出要点 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc --noEmit` 无输出；`error TS` 计数 0 |
| `node --test test/mobile-*.test.mjs` | 0 | `tests 215 / pass 215 / fail 0`（1.14s） |
| `node scripts/mobile-parity-gate.mjs` | 0 | `web page routes=48 miniapp pages=63 app routes=16 classified=48 unclassified=0 verdict=pass`（commit=53f74d23…） |
| `node openspec/changes/web-typescript-resolution-after-symlink-migration/acceptance/web-typescript-resolution-after-symlink-migration.mjs` | 0 | `PASS 负例基线：修复前 23 处解析失败（14 个模块）` / `PASS 当前树 web typecheck exit 0，零 TS2307` / `PASS 严格项仍在` / `PASS 共享源码未被 exclude` / `ALL PASS` |

附加回归（同批改动面）：

- `node --test scripts/test-facet-shell-labels.mjs`：11/11 pass（exit 0）
- `node --test test/ability-interface-catalog.test.mjs`：3/3 pass（exit 0）
- `node --test scripts/test-facet-conversation-smoke.mjs`：3/3 pass（exit 0）
- `node --test test/platform-board-spec-ops.test.mjs test/ability-interface-catalog.test.mjs facet/web/src/lib/ability-forms.test.mjs scripts/test-facet-conversation-smoke.mjs scripts/test-facet-shell-labels.mjs`：32/32 pass（exit 0）
- `node scripts/check-locales.js`：all 7 locale bundles OK（exit 0）
- `node scripts/check-component-registry.mjs`：`component supply ok`（exit 0）
- `biome check <8 个改动文件>`：`Checked 7 files … No fixes applied`（exit 0；lock 不在检查参数里）
- `npm ci --dry-run --ignore-scripts`（只拷贝 `package.json`+`package-lock.json` 的临时目录）：`added 1411 packages`，exit 0（lock 与 package.json 一致）
- 已知旁路：`node scripts/check-domain-abilities.mjs` exit 1，报 36 条既有 `packId (none) not in backing.packBindings` / `must list at least one skill`（该脚本不检查 `ops`/`widgets`，本次未改 `packId`/`skills` 字段）
