# 加固记录：把「能跑」变成「跑不坏」

> 本文分两轮。**第一轮（v0.5.0）**是九道闸门与 6 个缺陷；**第二轮（v0.6.0 → v0.8.0）**是迁移层与它顺手抓出的 5 个缺陷，见文末第 7 节。

这一轮不加组件。加的是**会红的判据**——因为下一步是拿它重写所有存量系统的人机/机机交互界面，
上线之后每一次误判都是真实的返工，所以判据必须先被证明有咬合力，再谈组件广度。

结论先给：**9 道闸门全绿，其中 4 道是本轮新增**；顺手修掉 6 个真实缺陷（3 个是用户看得见/读屏看得见的）。

---

## 1. 闸门总表（`npx ds verify --full` 一条命令跑完）

| # | 闸门 | 判什么 | 有咬合力的证据（本轮实测） |
|---|---|---|---|
| 1 | 契约 `gen.mjs` | 17 个组件契约的 schema：必填字段、枚举维度白名单、反模式 id 形态 | 缺 description / 自创维度 → 直接失败 |
| 2 | 漂移 `check.mjs` | 契约 ↔ CSS ↔ 页面类型 ↔ demo 四方对齐（71 个变体选择器双向） | 塞一条 `.ds-btn[data-variant="destructive"]` 立刻报错 |
| 3 | 适配器 `check-adapters.mjs` | 生成物新鲜 / `antd` 只出现在 `adapters/` / 契约 `baseVersion` 与 package.json 逐字一致 / 无 `{...rest}` 透传 | 三个红样本各自报错（见 v0.4 记录） |
| 4 | **用法 `lint-ast.mjs`**（本轮换引擎） | DS001–DS014 共 13 条规则，AST 解析 TSX | 红样本 `settings-page.tsx` = 10 error / 3 warn；绿样本 0/0；**注释与字符串里的示例代码 0 误报**（旧正则版 3 条） |
| 5 | **类型 `tsc --noEmit`**（本轮新增） | 契约 props 在编译期约束，不靠运行时 | `<Button type="primary">` → `TS2322: Property 'type' does not exist`；改成 `variant="primary"` → 0 错 |
| 6 | **对比度 `check-contrast.mjs`**（本轮新增） | 契约声明的 26 组「谁压在谁上面」配对 × 明暗两套，WCAG 2.1 1.4.3 正文 4.5:1 | 修正前 22/26；Tag success 4.20、warning 3.56 → 修正后 **26/26** |
| 7 | **一致性 `conformance.mjs`**（本轮新增） | 同一份契约、两套实现、同一批断言：16 条（加载 / Modal / Select / DatePicker / Table / axe ×2）+ 2 条观测 | 两版全绿 **14 PASS / 0 FAIL**；红对照：断言跑到 `data-part` 与 `role` 上，谁掉语义谁红 |
| 8 | **契约版本 `contract-version.mjs`**（本轮新增） | 相对最新发布快照按 semver 判 major/minor/patch | 删 Button 的 `variant=ghost` → `[major] 删除取值 ghost`，建议 0.5.0 → 1.0.0；`--check` 退 1 |
| 9 | 行为 `spec.mjs` | 18 条断言跑真 Chromium；`?disable=1` 必须掉到 13 条失败 | 判据自己被证明有区分力 |

`ds verify` = 闸门 1–6 + 9（静态，约 25s）；`ds verify --full` 再加闸门 7（要 Chromium，约 40s）。

---

## 2. 本轮修掉的真实缺陷（每一条都有前后数字）

### 2.1 12px 的 Tag 读不出来（用户可见 + 读屏可见）

| Tag | 修前 | 修后 |
|---|---|---|
| success | `#12805C` on `#E3F0EB` = **4.20** | `#0B6B4C` on 同底 = **5.57** |
| warning | `#B26A00` on `#F4EADB` = **3.56** | `#8A5200` on 同底 = **5.37** |
| danger | 4.70（勉强） | `#B02418` = **5.60** |

做法不是"把颜色调深一点"，而是补一层语义：新增 `color.state.{success,warning,danger}-ink`
（压在淡底上的文字色），暗色另给一组亮值 `#5FD3A8 / #E9A94A / #FFA198`。
底色沿用 12%/14% 的品牌色混合，视觉不变，只有文字变清楚。

### 2.2 暗色主题的三处硬伤

- 品牌淡底 `#E8F1FE` 在暗色里没被覆盖 → 深底上贴一块白纸。→ `brand.subtle = #16283F`。
- 品牌色只有一组 `base/hover`，既当按钮填充又当淡底上的文字 → 拆出 `brand.fg`（浅 `#1A5FD0` / 暗 `#8CBCFF`）。
- 表单报错文字、`Text[data-tone=danger]` 用的是填充色 → 暗底上 3.09，改指 `state.danger-ink`（8.99）。

### 2.3 DatePicker：受控 prop 冻结（最贵的一个）

现象两条，都很隐蔽：

1. 选了日期，输入框显示正确，但格子上的 `aria-selected` 恒为 `false` → 读屏用户永远听不到"你选了哪天"。
2. 关掉再打开，选中项被悄悄改成"今天"，输入框跟着漂移。

根因：传给 Zag 的是 `value`（受控），机器一直用"打开那一刻"的那份值；同时弹层 OPEN 会顺带发一次
以今天为值的变更事件，我们照单全收。

修法（`behavior/src/behavior.js`）：受控 + 只承认"用户在面板里动过手"的变更（监听挂在 `positioner` 上，
每次弹出复位），非用户变更用 `machine.updateProps({ value: current })` 押回去。
修后：选 12-15 → 重开仍是 12-15，`aria-selected` 回读一致；键盘 →/Enter 同样成立。

### 2.4 零依赖版"只有那颗 5px 箭头能开"

点输入框不展开，点小箭头才展开；antd 版点哪都展开。同一个契约下这是两种交互。
→ select / datepicker 的 `[data-part=control]` 补 click → OPEN。一致性断言 A3/A4 现在按"点控件"跑，两版一致。

### 2.5 `variant="danger"` 在两套实现里是两种东西

antd 版渲染成描边红按钮，零依赖版是实心红。名字一样、长得不一样，等于契约没生效。
→ `BTN_TYPE.danger = 'primary'` + `danger`：两版都是实心（暗色白字对比度 5.66）。

### 2.6 测量脚本的「静默零」

`measure.mjs` 里 lint 路径还指向改名前的 `lint.mjs`，进程失败 → findings 空 → 打印 **0 error**。
这是最坏的一种绿：把"没测到"当成"没问题"。→ 改指 `lint-ast.mjs`，拿不到可解析 JSON 直接非零退出。
修后真实数字：`agent-attempt.tsx` = 11 error / 先验残留 5（33%）/ 决策数 1.00。

---

## 3. 一致性验收怎么才算"有咬合力"

判据只认**契约里写过的东西**：角色、可访问名、键盘轨迹、行数。不碰类名、不碰 DOM 结构——
否则测的是 antd 和 Zag 的实现细节，不是契约。

本轮为了让它真能红/真能绿，改了三处测试设计（这三处都是"测试自己错"的教训）：

| 曾经的假红/假绿 | 原因 | 现在 |
|---|---|---|
| A3「选项只有 2 个」 | antd 是虚拟列表，只渲染可见项；数 DOM 条数等于测它的内部实现 | 只断 `aria-expanded` + 键盘改值 + 重开后 `aria-selected` 回读 |
| A4「Esc 没有关闭」「点击后没有面板」 | 面板被 0 高度裁掉时，内部表格的 rect 仍是满高 → 永远判"打开"；antd v6 面板又没有 `role=grid` | 可见性用**中心点 elementFromPoint 命中自己**判定；面板识别加一条语义等价路径（≥28 格的表格 = 日历网格） |
| A8「选中日没有 aria-selected」 | 空日历本来就没有选中项 | 先点一天造出选中态，再读语义 |

---

## 4. 偏差登记（`conformance/deviations.json`，每次运行覆盖写）

| 目标 | 缺口 | 影响 | 处置 |
|---|---|---|---|
| antd v6 DatePicker | 日历面板无 `role="grid"` / `role="gridcell"` / `aria-selected` / 月份朗读文本 | 读屏用户听到的是一张裸表格，听不到"选中/今天" | **登记为偏差，不静默**（见 `docs/DECISION-004`）：文档与 AGENTS.md 如实声明；React 侧需要严格 APG 时改用自研 Zag DatePicker；同时准备提 upstream。**不接受"看不见就等于没有"** |

零依赖版对应项：35 格，语义完整（`gridcell` + `aria-selected` + 焦点回补）。

---

## 5. 契约版本化

- `contract/releases/0.5.0.json`：冻结快照（17 个组件 + conventions + tokens，hash `79950c2d5d5b0391`）。
- `ds contract` 打印 diff 并给出建议版本；`ds contract --check` 接在 `verify` 里——**改了契约不冻结版本，闸门就红**。
- `generated/AGENTS.md` 头部与 `generated/version.json` 都写明当前契约版本，agent 知道自己对着哪一版写代码。

---

## 6. 这套东西现在能证明什么、还不能证明什么

能证明：

- 契约改了会不会破坏用方（semver diff 会算）。
- 两套实现的角色/键盘/语义是否一致（16 条断言）。
- 12px 文字在明暗两套皮肤上是否读得出来（26 组配对）。
- agent 写得对不对（13 条规则 + 编译期类型 + 可自愈的错误码与 fix）。

还不能证明（重写存量系统之前必须补的）：

1. **真实页面的迁移成本**：现在的测量样本是我们自己写的红/绿样本，不是 100 个真实页面。rounds-to-correct 的真实值仍缺输入。
2. **视觉回归**：截图有，但没做基线 diff。改一个 radius 不会有人发现。
3. **组件覆盖面是按"我们有 17 个"排的，不是按"存量系统用了什么"反推的**。需要先扫一遍存量系统的组件清单。
4. **antd 升级**：底座从 6.7.4 往上升时会发生什么，只有适配器闸门能兜住"版本号不一致"，兜不住行为变化——需要一份升级红样本。

---

## 7. 第二轮（v0.6.0 → v0.8.0）：迁移层 + 它抓出的 5 个缺陷

第一轮把「单页写对」做成了闸门；第二轮解决的是另一件事——**存量系统怎么搬过来，且这套搬法本身要能活**。
产物是 `packs/ds-migrate`（六条命令 / CLI + Skill + MCP 三入口 / 台账），设计说明在 [`MIGRATION-PACK.md`](MIGRATION-PACK.md)。
闸门从 9 道加到 **10 道**：第 10 道在真实工程 `legacy-demo` 上跑 scan→plan→migrate→verify，契约一改就可能红。

实测：原始 antd 代码 4 个文件 → round 1 自动迁移 2 个（61 处编辑）+ 阻塞 2 个；人按阻塞理由改完后 round 2 收敛到 4/4，lint 0 / tsc 0，`migrate` 复跑 0 编辑（幂等）。

**它顺手抓出的缺陷，都是「静态闸门绿着、实际已经烂了」那一类：**

| # | 缺陷 | 为什么闸门没抓住 | 修法 |
| --- | --- | --- | --- |
| 7 | `gen.mjs` 的 `rmSync(generated/)` 把 `gen-antd.mjs` 的产物（`react-props.ts`、`antd-theme*.json`）一起删掉，单跑 `ds gen` 后 tsc 报 14 个 TS2307 | `verify` 里两个生成器总是连着跑，单跑的场景没人测 | 清理范围改成白名单 |
| 8 | `typeOf()` 遇到不认识的契约类型返回 `unknown` → `children?: unknown` → 一串与真因无关的 TS2322 | 「未知变 unknown」在类型层面是合法的 | 未知类型直接抛错并列出合法取值 |
| 9 | `FormField` 契约里有（含 a11y 三条），`adapters/` 里从来没有实现；`Checkbox / Pagination / Spinner` 同样 | 适配器闸门对 `base:"self"` 直接 `continue` | 补齐 4 个实现；闸门要求自有组件也有 `export function` |
| 10 | 台账说谎：人改完的文件永远停在 `blocked`；已 `verified` 的文件被降级成 `clean` | 台账状态是「写进去的」，不是「推出来的」 | 状态从事实重推（`attempts>0` + 闸门绿 = `verified`），并保证不降级 |
| 11 | `Input` 的 label 用 `<span id>` 包输入框，`htmlFor` 指向 span 而非 input，读屏拿不到字段名 | 静态闸门看不出 DOM 关系错位 | `id` 直接下发给输入框 |

两次契约演进同样由迁移顶着走：`Card.title`（0.6.0）、`Text.children` 放宽 + `compat:"widening"` 语义（0.7.0）、`Input.label` 与 `Select/Switch` 对齐（0.8.0）。**契约不是设计出来的，是被真实迁移逼出来的。**

第二轮之后，「还不能证明」的第 1、3 条降级了：迁移成本已有工具与合成工程可测，组件覆盖面可以由 `dsm scan` 对真实项目反推。仍然缺的只有真实存量的技术栈与页面量级，以及多 agent 并发写同一批页面的 ACL / 审计。
