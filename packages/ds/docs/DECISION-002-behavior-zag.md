# ADR-002：行为层改用 Zag 状态机（取代自写）

- 状态：已采纳（2026-12-23）
- 取代：`ADR-001` 中"行为层留空、先自己写一版"的那部分；视觉层自建、契约层自造的结论不变。

## 背景

ADR-001 的结论是"视觉层自建、行为层留空可换"。落到 v0.1 时为了把闸门跑起来，行为层被手写了 283 行（`dialog` / `select` / `date-picker`）。它在自写的那一版上跑到了 18/18。

问题不在能不能跑通，在**跑通之后修了什么**。四个 bug 全是同一类：

| bug | 根因 | 谁来负责 |
|---|---|---|
| 按一次方向键面板就关 | 重渲染销毁焦点节点 → `focusout(relatedTarget=null)` 被当成离开 | 焦点生命周期 |
| 未打开的 `<dialog>` 占版面 | `.ds-modal{display:grid}` 盖掉 UA 的 `display:none` | 状态与可见性绑定 |
| 日历面板溢出视口 | 手工定位没算可用空间 | 定位/碰撞 |
| `<dialog>` 的 inert 与 Tab 循环 | 平台语义只覆盖了一部分 | 焦点陷阱 |

这四件事在成熟库里都是**已被解决且被大量生产验证**的，自写的唯一收益是"少一个依赖"，代价是每次都要重新踩。

## 决策

**行为层改为依赖 Zag（`@zag-js/*`，MIT，Chakra 团队维护），版本精确锁死；仓库里只保留一个薄适配器。**

适配器 `behavior/src/behavior.js` 做三件事，且只做三件事：

1. 用 `new VanillaMachine(machine, props)` 建机器；
2. `machine.subscribe(render)`，在 `render()` 里把 `api.getXxxProps()` 铺到已有 DOM（`spreadProps`）；
3. 把引擎给的数据渲染成结构（`api.weeks` → 日历格）。

它不实现键盘模型、不算焦点顺序、不拼 aria、不做定位。

### 为什么是 Zag 而不是 Radix

| | Zag（选中） | Radix UI | Ark UI |
|---|---|---|---|
| 框架 | 一套 machine + React/Vue/Solid/vanilla 适配器 | 仅 React | React/Vue/Solid（底层就是 Zag） |
| 日期选择器 | 自带（APG 日历键盘模型） | 无，需 `react-day-picker` | 自带（同 Zag） |
| DOM 约定 | anatomy + `data-scope`/`data-part`/`data-state`，与我们的 `data-*` + 纯 CSS 模型同构 | `data-state`，但结构由组件内部决定 | 同 Zag |
| 风险 | 社区体量小；anatomy 约束强 | 最成熟、star 最多；锁 React | 介于两者 |

决定性因素是**日期选择器**和**框架未知**：存量系统的技术栈至今没确认，而日期网格是唯一一块"自己写一定写不对"的东西。选 Zag 可以用同一套机器同时喂 vanilla 演示、React 存量系统、将来的 Vue/Solid 页面，视觉层一行不改。

如果后面确认"全是 React"，正确的做法不是推翻重来，而是**换适配器**：`@zag-js/react` 用法等价（`useMachine` + `api.getXxxProps()`），DOM 与 CSS 不动。真要换到 Radix，代价集中在 Modal/Select 两个组件的 DOM 结构与 CSS 选择器（约 60 行），契约与闸门不动。

## 代价（实测，不是估算）

| 项 | 数值 |
|---|---|
| 安装包数 | 27 个（Zag 三件套 + `@internationalized/date` 等） |
| 产物（未压缩） | 478 KB（`behavior/ds-behavior.js`） |
| 产物（min） | 205 KB |
| 产物（min + gzip） | 64 KB |
| 版本坑 | `1.49.5` 的 `dialog/combobox/date-picker` 依赖 `@zag-js/core@1.49.5`，而 core 只发到 `1.49.4` → 全部 pin 到 `1.49.4`，并且**契约里记版本、闸门核对 package.json** |

64 KB gzip 换掉三套自写状态机，是这一轮最划算的交易；但它也说明**不能无脑全量引入**：组件数上去后要按需拆包（每个 route 只带用到的机器），这条已写进退出条件。

## 被放弃的做法（及原因）

- **"参考成熟库的实现自己写"**：这是最贵的一条路。参考等于抄一遍，抄完就分叉，上游修 bug 与你无关，你的 bug 上游也不会修。
- **整套组件库连视觉一起用（antd/MUI）**：存量系统本来就没有统一标准，唯一必须自造的语义与视觉会被一起锁死。
- **copy-in 源码**：半年后无人能升级。

## 闸门相应升级

`scripts/check.mjs` 的行为闸门从"文件里有没有 initXxx 函数"改成两条硬校验：

1. 契约声明的 `mounter` 必须在适配器 `MOUNTERS` 里注册——否则 agent 会以为有行为；
2. 契约声明的 `engine` + `engineVersion` 必须与 `package.json` 实际依赖**逐字符一致**。

这样"契约说有行为、其实没挂上"和"文档写 1.49.4、装的是别的"都无法静默通过。

## 退出条件

1. 包体预算：单页首屏 gzip 超过 40 KB 且拆包后仍降不下来 → 按组件拆独立 bundle，或换 Radix（只用 dialog/popover）+ `react-day-picker`。
2. 技术栈确认全 React 且团队要求最小依赖 → 换 `@zag-js/react` 适配器（不动 DOM/CSS），或整体换 Radix（动 2 个组件的 DOM/CSS）。
3. Zag 停更或关键组件长期不修 → 迁 Ark UI（同 anatomy 思想，迁移成本低于迁 Radix）。
