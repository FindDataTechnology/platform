# DS 契约层 + 视觉层 + 行为层 + 迁移层（AI-native 设计系统 · 契约 v0.8.0）

不是从零手搓的 UI 库，也不是「自己写一遍再说是参考了谁」。**契约与皮肤归我们，实现全部外包。**

```
契约层（自造）     contract/*.json —— 唯一真相源：维度/枚举/a11y/反模式/错误码/surface 白名单
皮肤层（生成）     contract/tokens.json → styles/ds.css 的变量 + generated/antd-theme*.json
适配层（薄）       adapters/react/*.tsx —— 全仓唯一允许 import "antd" 的地方，约 13 行/组件
实现层（外包）     antd 6.7.4 + react 19.3.1 —— 渲染、键盘、焦点、ARIA、定位、虚拟滚动全归它
零依赖实现（备选） behavior/src/behavior.js（Zag 1.49.4）+ styles/ds.css —— 技术栈不确定时的保险
规则层（自造）     surfaces / conventions / lint-ast / 十道闸门  ← 真正属于你们的资产
证据层（自造）     behavior-spec 18 条 + conformance 16 条 × 2 实现 + 52 项对比度，全部带红对照
迁移层（自造）     packs/ds-migrate —— 把存量 antd 代码搬到契约上的流水线（CLI / Skill / MCP 三个入口）
```

两条实现路径共用同一份契约：`demo/` 是零依赖版（原生 HTML + Zag），`demo-react/` 是 antd 版。
页面代码从头到尾不 import antd，只 import 适配器——**换底座，页面一个字不用改**。

为什么实现必须外包、三条硬规则、代价与退出条件见
[`docs/DECISION-003-contract-own-implementation-borrowed.md`](docs/DECISION-003-contract-own-implementation-borrowed.md)；
零依赖路径的选型见 [`docs/DECISION-002-behavior-zag.md`](docs/DECISION-002-behavior-zag.md)、
[`docs/DECISION-001-visual-vs-behavior.md`](docs/DECISION-001-visual-vs-behavior.md)。

**加固记录（十道闸门、13 个真实缺陷、偏差登记）在 [`docs/HARDENING.md`](docs/HARDENING.md)；
迁移层（CLI / Skill / MCP、台账、契约反向演进）在 [`docs/MIGRATION-PACK.md`](docs/MIGRATION-PACK.md)；
交给潮汐六岗的归位方式（含 fc 主题桥）在 [`docs/TIDE-INTEGRATION.md`](docs/TIDE-INTEGRATION.md)。**
日历语义的已知偏差与出口在 [`docs/DECISION-004`](docs/DECISION-004-calendar-a11y-deviation.md)。

## 一条命令

```bash
npx ds verify --full             # 十五道闸门一次跑完（含一致性 / axe / 迁移流水线 / 传感面 / native 车道 / normalize 车道，约 85s）
npx ds doctor                    # 环境自检：node / antd / react / chromium / 生成物
npx ds measure examples/agent-attempt.tsx --round 1
npx ds contract                  # 契约 diff：按 semver 判 major/minor/patch
npx ds add Toast                 # 新组件脚手架（契约 + 适配器 + 3 个尺寸选择器）

node packs/ds-migrate/bin/dsm.mjs plan --root <你的项目>   # 存量项目迁移计划（不改代码）
node packs/ds-migrate/mcp/server.mjs                        # 同一套能力的 MCP 入口（stdio）

node scripts/telemetry-spec.mjs                             # 传感面验收：真点击，19 条断言
node packs/ds-observe/bin/dso.mjs report --run <label>      # 组件传感事件报表（摩擦/空态/越界）
node packs/ds-observe/bin/dso.mjs compare <before> <after>  # 改动前后同口径对比（交付证据）
node packs/ds-observe/mcp/server.mjs                        # 取数能力的 MCP 入口（stdio）
```

子命令：`gen` `check` `lint` `typecheck` `contrast` `conformance` `contract` `contract:snapshot`
`spec` `measure` `build` `verify` `add` `doctor`，全部支持 `--json`。

`ds` 是唯一入口（`bin: ds`）：规则散在五个脚本里时，agent 得先「知道该跑哪个」才能跑，那一步就是失败点。
所有子命令支持 `--json`。

## 跑起来（分步）

```bash
node scripts/gen.mjs                                  # 校验契约 → 生成产物
node scripts/gen-antd.mjs                             # 契约 → antd 主题（明/暗）+ react props 类型
node scripts/check-adapters.mjs                       # 适配器闸门：生成物新鲜 / 底座只许在 adapters/ / 版本一致
node scripts/check.mjs                                # 契约 ↔ CSS ↔ 页面类型 ↔ demo 四方对齐
node scripts/lint-ast.mjs examples/settings-page.tsx        # 红对照：10 error / 3 warning
node scripts/lint-ast.mjs examples/settings-page.fixed.tsx  # 绿对照：0 error
node scripts/lint-ast.mjs --json <file>                    # 机器可读，给 agent 自愈用
node scripts/check-contrast.mjs                            # 对比度：26 组配对 × 明暗，26/26
node scripts/conformance.mjs                               # 两套实现同一批断言：14 PASS / 0 FAIL / 2 观测
node_modules/.bin/tsc --noEmit -p tsconfig.json            # 契约 props 的编译期闸门
npm run build:behavior                                # 零依赖版：适配器 → behavior/ds-behavior.js
npm run build:react                                   # antd 版：demo-react → demo-react/out（esbuild，约 5s）
node scripts/spec.mjs                                 # 行为验收：绿 18/18，红 ?disable=1 必须失败

# 看真实渲染（无需构建）
open demo/index.html                # 浅色
open "demo/index.html?theme=dark"   # 暗色
open "demo/index.html?open=dialog"  # 弹层打开态（真 <dialog> + ::backdrop）
open "demo/index.html?open=select"  # 下拉展开态
open "demo/index.html?open=date"    # 日历展开态

open demo-react/index.html                       # antd 版（同一份契约）
open "demo-react/index.html?theme=dark"           # antd 版暗色
open "demo-react/index.html?open=dialog"          # antd Modal
```

零依赖，node ≥ 18。

## 当前规模

| 项 | 数量 |
|---|---|
| 组件契约 | 17（Button / Input / FormField / Text / Card / Stack / Divider / Tag / Switch / Checkbox / Table / Pagination / Empty / Spinner / Modal / Select / DatePicker） |
| 页面类型（surface） | 3（settings / list / detail） |
| 契约↔CSS 变体对齐 | 71 个选择器，双向校验 |
| 入口命令 | 1 个（`ds`），14 个子命令 |
| 视觉层 | 1 个 CSS 文件，370 行，浅色 + 暗色 |
| 适配层（antd 版） | 7 个通用组件共 163 行（≈15 行/个）+ 10 个自有组件 168 行 + 皮肤映射 34 条 |
| 零依赖版 | 1 个适配器（258 行）+ 3 台 Zag 机器，产物 205 KB min / 63 KB gzip |
| antd 版产物 | 1.02 MB / gzip 337 KB（含 react 19 + antd 6 + dayjs） |
| 行为验收 | 18 条断言，绿 18/18，红对照 11 条失败 |
| 一致性验收 | 16 条断言 × 2 套实现（含 axe WCAG 2 A/AA），14 PASS / 0 FAIL / 2 观测 |
| 对比度 | 26 组配对 × 明暗 = 52 项判定，26/26 通过 |
| 契约版本 | 0.10.0（hash `679e97e8714669b8`），六次冻结快照 0.5→0.6→0.7→0.8→0.9→0.10，semver diff 接在 verify 里 |
| 分发入口 | 4 个 harness 文件 + 1 份 2.4KB 速查，全部生成 |
| 迁移包 | CLI 292 行 / 引擎 336 行 / MCP 110 行，六条命令，台账落 `.dsm/ledger.json` |
| 传感面 | 17 个组件全部带感应；13 个已落地交互事件 + 5 个带理由的 planned；契约声明↔实发双向对账 |
| 取数包 | `ds-observe`：ingest/report/compare/query/status/drop + 5 个 MCP 工具；18 项数值断言 |
| 传感面验收 | 真 Chromium 19/19 绿，红对照 0 事件；基线 40 条事件（blockedRate 20%、空态率 100%） |
| 与范式层对齐 | `--fc-*` Layer 1 共 56 个，37 个指向 ds token，19 个登记为缺口并写明理由（`generated/fc-bridge.css`） |

## 十五道闸门（都能跑，都挂在 CI 上）

一条命令：`npx ds verify --full`。完整判据与有咬合力的证据见 [`docs/HARDENING.md`](docs/HARDENING.md)。

1. **契约闸门**（gen）：prop 缺描述、自创枚举维度、反模式 id 不合规 → 直接失败。
2. **漂移闸门**（check）：契约声明的变体在 CSS 里没有选择器 → 报错；CSS 里有契约没声明的变体 → 也报错。双向。
3. **适配器闸门**（check:adapters）：① 生成物重跑逐字节一致；② `import "antd"` 只许出现在 `adapters/`（DS007）；③ 契约 `base`/`baseVersion` 与 `package.json` 逐字符一致；④ 适配器不许 `{...rest}` 透传。
4. **用法闸门**（lint-ast）：**13 条规则（DS001–DS014），AST 解析而非正则**。注释和字符串里贴的示例代码不再误报（旧正则版 3 条误报，AST 版 0）。红样本 10 error / 绿样本 0 error。
5. **类型闸门**（tsc --noEmit）：契约 props 在编译期约束。`<Button type="primary">` 直接 `TS2322`，因为契约里没有 `type`——agent 的记忆型 prop 在这一层就死掉。
6. **对比度闸门**（contrast）：26 组「谁压在谁上面」的配对 × 明暗两套，WCAG 2.1 1.4.3 正文 4.5:1。Tag 的 success/warning 曾只有 4.20/3.56，肉眼审稿看不出来，只有算得出来。
7. **一致性闸门**（conformance）：同一份契约、两套实现（零依赖 Zag / antd 6）、同一批断言。只认角色、可访问名、键盘轨迹、行数，不碰类名与 DOM 结构。16 条 + 2 条观测，另含 axe（serious/critical 计入，可登记白名单）。
8. **契约版本闸门**（contract --check）：相对最新发布快照算 semver。删一个枚举取值 → `major`，加一个可选 prop → `minor`。改了契约不冻结版本，闸门就红。
9. **行为闸门**（spec）：真 Chromium 跑 18 条断言；`?disable=1` 关掉行为层必须掉到 13 条失败——判据自己先被证明有区分力。
10. **迁移流水线闸门**（dsm verify on `legacy-demo`）：在真实工程上跑 scan→plan→migrate→verify。契约一改，迁移映射就可能指到不存在的 prop；没有这条，包会在第一次真用的时候才发现自己烂了。
11. **传感面对账闸门**（`check-telemetry`）：契约里声明的事件必须在适配器实现块里真的 `emit`，代码里发的事件必须在契约里声明，字段必须在字典内、不许命中隐私 denylist。**声明了永远不发**是这类契约最典型的无声腐坏。
12. **取数链路闸门**（`check-observe`）：手写一份每个数都已知的事件集，跑真 CLI 与真 MCP，逐个数对（18 项）。另加 `telemetry-spec`（真 Chromium 真点击 19 条断言，只在 `--full`）。
13. **映射缺口闸门**（`dsm plan --strict` on `fixtures/native-only`）：一个全是手搓原生控件的仓，plan 不许平静地说「计划 0 个文件」，必须退 3 并点名缺口。没有它，第一次对自有系统跑迁移会把 663 个控件读成「没活干」。
14. **native 车道闸门**（`check-native-lane`）：14 项断言，含三条红对照 —— ① 原子件文件缺失时 `plan --strict` 必须退 3；② 只剩「写明理由保留」的控件时必须退 0（全部分类完毕 ≠ 有缺口）；③ 第二次 migrate 不许再产生编辑。核心不变量：换标签是**恒等变换**，className / aria-* / data-* / onClick 一个都不许动。
15. **normalize 车道闸门**（`check-normalize-lane`）：15 项断言，验的是「把裸原子件搬到命名配方」时的**分类保守性** —— ① 只有纯布局类（`shrink-0`）的差别仍认作同一配方；② 表达式 `className={cn(...)}` 一律交给人，不猜；③ 多出来的视觉类**整件阻塞**并报出「离哪个配方最近、多了哪些类」（`near:row.nav:-∅+legend-only`），绝不悄悄丢掉；④ 幂等：产物再跑 0 编辑。红对照：把「保留布局类」改坏 → 闸门退 1。真几何不在这一层判，在 `dsm visual`（真 Chrome）。

传感面的设计、采集边界与闭环用法见 [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md)。

## 测量（这一节比上面所有节都重要）

三个数，缺一个都不能下结论：**轮次到正确**、**先验残留率**、**每元素决策数**。
`ds measure` 直接给，带 `--round` 会追加到 `docs/measure-log.jsonl` 供多轮对比。

当前基线（自测，不是真 agent 跑出来的）：模拟「凭 antd 记忆写设置页」的样本 → **11 error / 先验残留 5（33%）/ 决策数 1.00**；
符合契约的样本 → **0 error / 0 残留 / 1.69**。口径为 AST 引擎（旧正则版同一样本是 13 error / 47%，差异来自不再误报注释与字符串）。
判据：轮次 ≤ 2、残留率 ≤ 15%、决策数 1.2–2.0。限定条件与协议见 [`docs/MEASUREMENT.md`](docs/MEASUREMENT.md)。

## 产物与去向

| 产物 | 去向 | 作用 |
|---|---|---|
| `generated/AGENTS.md` | 仓库根 | 有 shell 的 harness |
| `generated/CLAUDE.md` | 仓库根 | `@AGENTS.md` 引用 |
| `generated/.cursor/rules/*.mdc` | 仓库根 | Cursor |
| `generated/.github/copilot-instructions.md` | 仓库根 | Copilot |
| `generated/cheat-sheet.md` | 仓库根 / 对话粘贴 | 纯聊天场景，预算 4096B |
| `generated/contract.json` | 任意可读位置 | 机器可读全量契约（≈44KB） |
| `generated/tokens.css` / `.ts` | 前端工程 | token 落地，含 `[data-theme="dark"]` |
| `generated/antd-theme.json` / `-dark.json` | 前端工程（ConfigProvider） | antd 皮肤，由 tokens 算出来，勿手改 |
| `generated/react-props.ts` | 前端工程 | 每个组件的 props 类型，全部由契约生成 |
| `behavior/ds-behavior.js` | 前端工程 | 零依赖版产物（构建生成，勿手改）；改行为请改 `behavior/src/behavior.js` |
| `demo-react/out/` | 演示 | antd 版打包产物（`npm run build:react`） |

**降级矩阵**

| harness 能力 | 可用资产 | 失效 |
|---|---|---|
| shell + node | 全部 + 三个闸门 | 无 |
| 只读文件 | AGENTS.md + contract.json + cheat-sheet | 命令类 |
| 只能 web fetch | 把 `generated/` 发布成静态 URL | 本地生成 |
| 纯对话 | cheat-sheet（3.3KB） | 其余 |

## 用法（视觉层）

```html
<button class="ds-btn" data-variant="primary" data-size="md">保存</button>

<div class="ds-field" data-size="md" data-status="error">
  <label class="ds-field__label" for="credit">统一社会信用代码<span class="ds-field__req">*</span></label>
  <input class="ds-input" id="credit" data-size="md" data-status="error" aria-invalid="true" />
  <span class="ds-field__error" role="alert">长度不足 18 位</span>
</div>
```

框架包装层只做两件事：展开 `data-*` 属性、把受控状态映射到 `aria-*`。样式一行都不用重写——这是"换框架不换视觉"的原因。

## 已知边界（别当成完备）

- **antd 版锁 React**：存量系统里若有非 React 栈，走零依赖版（契约不变，页面只需换成 data-* 写法）。
- **antd 的内部 DOM 不是稳定 API**：v6 已把 `.ant-select-selector` 改成 `.ant-select-content`。任何依赖内部类名的自动化都会在 major 升级时断，视觉回归基线要按版本重建。
- **契约与 antd 的差异已知三条**（见 ADR-003 §7）：disabled 语义、Modal 初始焦点、主按钮 halo。差异被记录就不算 bug。
- **零依赖版的行为层只有 3 个**：Dialog / Select / DatePicker。级联、树、虚拟滚动走 antd 版。
- **包体是一笔明账**：三台机器 min 205 KB / gzip 64 KB。组件数再上去必须按组件拆包，不能整包进首屏。
- **DOM 被 anatomy 锁住**：`data-part="content|trigger|item|tableBody|…"` 是引擎的约定，改结构前先看它的 anatomy，否则行为静默失效（闸门只保证 mounter 与版本，不保证结构）。
- **弹层不做 portal**：面板挂在组件内部，落在 `overflow:hidden` 容器里会被裁。
- **lint 是 AST 级，但只认结构不认数据流**：跨文件传参、运行时拼出来的 variant 它看不出来；那类问题归 tsc 与 conformance。
- **迁移引擎只做静态改写**：不认识 memo/高阶组件包一层的写法，遇到就整文件阻塞（宁可不动，也不半迁移）。
- **基线是自测**：`agent-attempt.tsx` 是我写的模拟稿，证明「判据能测先验残留」，不能证明真 agent 的残留率。真实数字要等一个真实页面 + 技术栈。

## 下一批（按覆盖率排，不按完整性）

判据只有一句：**antd 有没有？有就适配，没有且语义具体就自己写。**

Tabs、Tooltip、Toast、Drawer、Upload、Form、Tree、Cascader —— 全部适配 antd，每个约 13 行。
属于我们的只剩「antd 没有的那些语义」：Empty、Tag、危险确认、DataSourceCard 这类领域形态，以及契约本身。
Divider / Stack / Text 这类纯静态的留在 CSS 层，不包装。

**但优先级不在这一行。** 加组件的边际价值已经接近零（每个 13 行、antd 都有）；真正卡价值的是两件：
① 真实存量项目的技术栈与页面量级（工具已就绪，缺真实数据）；② 多 agent 并发写同一批页面时的 ACL 与审计。
迁移流水线这条已经通了（`packs/ds-migrate`，在 `legacy-demo` 上头到尾验过），下一步是拿真实项目跑第一轮。

## 使用画像：`npm run usage`（0.10.0 起）

组件库不只知道"契约长什么样"，还得知道"业务到底怎么用它"。`scripts/usage-report.mjs` 把
传感面事件与业务仓源码两维合起来，出一份 `data/telemetry/summary.json`（机器）＋一段人读摘要。

```bash
cd <业务仓> && node <ds 路径>/scripts/usage-report.mjs          # 默认读 ./src 与 ./data/telemetry
node scripts/usage-report.mjs --since 2026-12-01 --check        # 巡检：退出码说话
node scripts/usage-report.mjs --json | jq '.neverAdopted'       # 给 agent/自动化
```

它回答的三个问题，都是"改契约"之前必须先看的：

1. **过度设计**：`unusedProps` —— 契约声明的字段业务从没传过（`children/key/ref` 这类结构位已排除）。
2. **白设计**：`neverAdopted` —— 契约有、代码里一次没写。
3. **盲区**：`adoptedIdle` —— 代码里写了、运行时一次没跑到（差异就是没测到的分支）。

运行时事件只证明"跑到的那些"，所以静态一维不能省；只靠运行时会把未打开的分支误判成"组件没人用"。
