# ADR-003：契约自持，实现外包

- 状态：已采纳
- 日期：2026-12-23
- 取代：无（是对 ADR-001 / ADR-002 的进一步收窄，不是推翻）
- 决策者：Bruce（方向）+ 我（选型与实测）

## 1. 一句话

**我们只拥有「契约」和「皮肤」，渲染与行为全部外包给成熟开源库（antd v6）。**
七个通用组件（Button / Input / Select / DatePicker / Modal / Table / Switch）的实现从「我们写」变成「我们登记」；两个有领域语义的组件（Tag / Empty）仍归我们。

## 2. 为什么改

前两轮走的是「视觉自建 + 行为借 Zag」。这已经比手写 283 行强，但仍然是**我们替每个组件负责**：

| 做法 | 我们永久承担的 | 每加一个组件要写 |
| --- | --- | --- |
| v0.1 手写行为层 | 键盘模型、焦点、ARIA、定位、4 个已知 bug 的全部后续 | ~40 行 JS + 一份 spec 断言 |
| v0.2 Zag 适配 | anatomy 结构、props 铺设、定位修正、版本 pin | ~30 行 JS + CSS + spec |
| **v0.3 antd 适配（本 ADR）** | **只有语义映射（常量表）与皮肤 token** | **~13 行 TSX，无常量以外的逻辑** |

用户的原话是「有一个很好的开源替代，就直接拿成熟的组件替代，我们主要做契约层」。这是对的，而且理由比「省事」更硬：

1. **正确性不可能靠自建追上**。antd 的 Table（虚拟滚动、固定列、展开行、筛选、排序）、DatePicker（区间、快捷选项、禁用日期、时区）、Upload、Form 校验——这些是十几人年 + 上千个 issue 磨出来的。我们自建只能得到「看起来像」。
2. **契约的价值恰恰在「实现不属于我们」时才最大**。实现是别人的，契约就是那道防波堤：antd 有 200 个 prop，agent 一旦可以直接触达，就会用 `type="primary" danger ghost size="small"` 一路写下去，契约立刻失效。所以适配器的唯一职责是**把 API 面收窄到契约**。
3. **LLM 的先验在 antd 上最强**。中文后台、企业 CRUD，模型对 antd 的写法几乎是零样本正确的。我们自造的组件名（`ds-stack`、`ds-field`）对模型是陌生词，每次都要读文档——这正是 Astryx 想解决而没解决的问题。

## 3. 三层结构（本 ADR 定稿）

```
contract/           ← 我们拥有。唯一的真相源：维度、枚举、a11y 要求、反模式、错误码、surface 白名单
generated/          ← 生成物。tokens.css / antd-theme(-dark).json / react-props.ts / AGENTS.md / cheat-sheet
adapters/react/     ← 我们拥有，但只写常量映射。全仓唯一允许 import "antd" 的地方
styles/ds.css       ← 我们拥有。零依赖版的视觉层 + 适配层补丁
```

三条硬规则（由 `scripts/check-adapters.mjs` 强制，不是口头约定）：

1. **底座只许出现在 `adapters/`**。业务代码 import `antd` 即 DS007。
2. **适配器的 props 必须是 `generated/react-props.ts` 里生成的类型**，也就是契约。antd 的 `type`/`ghost`/`status` 在这里不是「不建议用」，而是**类型上不存在**。
3. **不许 `{...rest}` 透传**。透传一次，契约就废了；闸门会直接报错。

## 4. 皮肤怎么做到「一套」

不是调 CSS，是**从 token 算出来**。`scripts/gen-antd.mjs` 里有一张 34 行的映射表（`MAP`），把 `contract/tokens.json` 的 32 个 token 映射到 antd 的 seed/alias token，主题以 `cssVar: { prefix: 'ds-ant' }` 输出。

- 明暗两套皮都由契约生成：暗色 = `tokens.json` 叠加 `theme-dark.json`，同一张 MAP 再跑一遍。`theme-dark.json` 里只写 9 个颜色，其余继承。
- 变量命名空间分开（我们是 `--ds-*`，antd 是 `--ds-ant-*`），但**值同源**。一致性靠「重新生成逐字节一致」这条闸门保证，不靠共用变量名——共用变量名只是看起来优雅，一旦有人手改 CSS 变量就静默漂移。
- 映射表里每一个 antd token 名都必须在 `ALLOWED` 白名单里，拼错立刻抛错。antd 对不认识的 token 是**静默忽略**的，这是必须挡住的失败模式。

## 5. 实测代价（数字，不是估计）

| 项 | 数值 |
| --- | --- |
| 我们写的适配代码 | `commodity.tsx` 152 行（7 个组件，含注释），`patterns.tsx` 28 行（2 个），`provider.tsx` 33 行，`overrides.css` 23 行 |
| 每个通用组件的边际成本 | **约 13 行 TSX**，其中逻辑为 0（全是常量表 + 字段搬移） |
| 新增的闸门 | `check-adapters.mjs` 101 行，四项判据 |
| 皮肤映射 | `gen-antd.mjs` 178 行，34 条映射 × 2 套皮 |
| 产物体积（React + antd 版 demo） | 1.02 MB 未压缩 / **gzip 337 KB** |
| 产物体积（零依赖 Zag 版） | 205 KB min / **gzip 63 KB** |
| 依赖数 | antd 6.7.4 + react 19.3.1（+72 个传递包）；Zag 版 27 个包 |

**体积这笔账必须诚实**：gzip 337 KB 换来的是 Table / DatePicker / Form / Upload / Tree 等几十个组件的完整行为，而 Zag 版的 63 KB 只换来 3 个组件。多组件后台用 antd 更划算；如果哪天出现「首屏只有一张表 + 两个按钮」的极端轻页面，那就是 ADR-002 那条退出条件生效的场景（按组件拆包或换 headless）。

## 6. 迁移中真实踩到的坑

| 现象 | 原因 | 修法 |
| --- | --- | --- |
| 开关旁的标签被压成每行两个字 | 适配器把 `.ds-switch` 当布局容器用了，而这是**视觉层给原生 Switch 的组件根类**（`width:36px;height:20px`），于是继承了一个 36px 宽的容器 | 换 `.ds-switch-row`。教训：组件根类是契约的一部分，适配器不能借来当容器 |
| 暗色下页底还是白的、输入框已经黑了 | 皮肤有两半：antd 那半由 `ConfigProvider` 换，我们 CSS 那半靠 `[data-theme="dark"]`，demo 忘了设 | `document.documentElement.dataset.theme`，一行 |
| 下拉选中项是一片高饱和浅蓝，不是契约里的 `brand.subtle` | antd 用 `controlItemBgActive` 从主色算 alpha，不是我们给 `optionSelectedBg` 就够 | 把 `controlItemBgActive` / `controlItemBgHover` 也纳入 MAP |
| 查 `.ant-select-selector` 超时，选择器根本不存在 | **antd v6 改了内部类名**：`selector` → `content` | 截图脚本改用 `.ant-select` 根节点点击。这条同时说明：antd 的 DOM 不是稳定 API，任何依赖内部类名的自动化都会在大版本升级时断 |
| 首次截图以为 Modal 溢出、按钮跑到灰底上 | 裁剪区域切掉了盒子左边，`.ant-modal` 实测 420×142 居中，没有溢出 | 量 `getBoundingClientRect` 再判断，不靠看图猜 |

## 7. 已知差异清单（不藏）

契约有几条 a11y 要求 antd 的默认行为不满足，我们选择了**显式偏离 + 补丁**，而不是假装一致：

1. **Button disabled**：契约要求 `aria-disabled` 且不移出 tab 序（读屏能发现）。antd 用原生 `disabled`，按钮彻底不可聚焦。适配器改为 `aria-disabled` + 点击阻断 + `.ds-btn--blocked { opacity:.5 }`，代价 3 行。
2. **Modal 初始焦点**：契约要求落在安全动作（取消）。antd 默认聚焦右上角关闭按钮，所以打开时能看到 ✕ 上有一圈 focus ring。目前接受，未改（antd 没提供干净的覆盖点，硬改要碰 DOM）。
3. **主按钮有一圈浅色描边**：antd v6 的 halo（`defaultShadow` 系），浅色下不明显、暗色下可见。可通过 `components.Button` 的 token 收口，本轮未做。

这三条都写进了契约的 `impl.note` 语境里。**差异只要被记录，就不会变成下一个人以为的 bug。**

## 8. 为什么不直接上 Astryx / shadcn / MUI

- **Astryx**：beta、React 19 + StyleX、权威知识源绑 CLI 进程（见第一轮的降级矩阵），且「180+ 组件」里我们真正需要的形态它未必都有中文后台语义。
- **shadcn**：copy-in。抄进仓库就等于我们维护分叉，违反本 ADR 的第一性原理（实现不归我们）。
- **MUI**：中文日期/表格/表单生态弱于 antd，`sx` 这套 styling 与「token 生成皮肤」冲突。
- **antd v6**：中文后台事实标准、token 系统可直接吃 DTCG、v6 的 cssVar 模式让「皮肤=数据」成立、LLM 先验最强。代价是 React 锁定与大版本 DOM 变化。

## 9. 风险与退出条件

| 风险 | 触发信号 | 退出动作 |
| --- | --- | --- |
| React 锁定 | 存量系统里有非 React 技术栈且量不小 | 契约不变，行为层回到 Zag 适配器（`behavior/src/behavior.js` 仍在，五闸门仍绿）——这是本架构最大的保险 |
| antd 大版本升级（v6→v7） | 内部类名/DOM 变化导致视觉回归基线失效 | 升级前先跑视觉回归与五闸门；只在 minor 内自动跟，major 手动评估 |
| 体积 | 单页首屏 gzip > 300 KB 且拆不动 | 按路由拆包（`adapters/react/` 已按组件分文件，天然可拆） |
| 契约被绕过 | lint 的 DS007 命中率上升 / 代码里出现 `antd` 字样 | 闸门已经拦；如果仍出现，说明有人在改 lint 规则，先审那次改动 |

## 10. 与 ADR-001 / ADR-002 的关系

- ADR-001 说「视觉自建、行为可换」——**仍然成立**，只是「行为」这一格的默认实现从 Zag 换成了 antd。
- ADR-002 说「行为层不自己写，依赖 Zag 状态机」——**结论保留**（不要自己写行为），选型升级为 antd。
- 本 ADR 新增的是：**视觉也不必自己造到像素级，只要 token 与契约在手上，皮肤就是生成物**。`styles/ds.css` 从「唯一实现」降级为「零依赖实现 + 适配层补丁」。
