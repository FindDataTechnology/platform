---
name: ds-migrate
description: 把存量前端搬到自有组件库上，三条车道：antd → @ds/ui（--lane antd，默认）、页面原生控件 → 本仓自研原子件（--lane native）、裸原子件 → 命名配方（--lane normalize，真 Chrome 量几何）。当用户要求「把这个项目/页面换成我们的组件库」「清理直连 antd 的代码」「页面别再手搓 button/input，统一走原子件」时使用；也用于查询迁移台账、生成迁移报告。不要用它做视觉重设计或新增组件。
---

# ds-migrate：把 antd 代码搬到契约上

这个包只做一件事：**把「import antd、手写 props」的代码，变成「import @ds/ui、按契约传参」的代码，并把不能机械判断的部分留给人。**

它不是脚本集合，是一条有台账的流水线。任何时候中断，下次都能从台账接着走。

## 第 0 步永远是接线（`dsm wire`）

三条车道都假设「本仓已经能用组件库」。这个假设先要被证明：

```bash
dsm wire --root <仓> --check     # 只验，不改
dsm wire --root <仓> --apply     # 改完立刻验证，失败自动回滚（排除用 --keep）
```

一条命令处理七件互相牵连的事：

1. `src/components/ui/<件>.tsx` 降为一行转发 —— 实现只有一份，页面 import 路径零改动
2. CSS 的 `@source`（两条：atoms 与 blocks）—— 相对基准是 **CSS 文件所在目录**，算错一级静默失效
3. `@import tokens.css` —— 语义色默认值，必须放在宿主 `@theme` **之前**（后出现者胜，宿主才能覆盖）
4. vite `resolve.alias`：`@ds/atoms` / `@ds/blocks` / `@ds/recipes`
5. tsconfig `paths`：含 react / react-dom / csstype 的类型单源；值以 `./` 开头，不写 `baseUrl`（TS5090/TS5101）
6. `vite.config.*` 与 `vitest.config.*` 的 `resolve.dedupe: ["react","react-dom"]`
7. 独立 `vitest.config.ts` 的 `@ds/*` alias（它不走 vite.config）

**第 6、7 条是「接线看起来成功、但页面/dev/测试跑不起来」的唯一原因**，而且前面五条全绿也发现不了：

- 组件文件在项目根之外，`import react` 从**它所在位置**向上找 `node_modules`，拿到的是 ds 仓那份。
  两个 React 实例 → `Cannot read properties of null (reading 'useMemo')`，看着像组件写错了。
- build 里 react 是 external，所以 `vite build` 一直通过；dev 与 test 才炸。
- 独立 `vitest.config.ts` 没有 `@ds/*` alias 时，整个测试文件加载不了，vitest 报 **"no tests" 而不是失败**
  —— 看起来像这个仓本来就没有测试。

所以接线完成后**必须真跑一次 `vitest run`**，不是只看 tsc 与 build。八仓实测（2026-12-24）：
fd-zhesi 36 / fd-shilun 46 / fd-juchuang 29 / fd-zhengxin 33 / fd-lex 128 / fd-wire 1127 / fd-paper-trading 74 全绿。

**判据只有一条**：本次 build 之后写出的 CSS 里，必须出现「atoms 有、本仓 src 没有」的独有类。
`tsc` 过、`vite build` 过、旧产物里有那些类——三种都不算通过，每一种都真发生过。

接线成功之后再来选车道。顺序反了会在 600 个手搓点上同时做设计决策。

## 组件库分三层，先认清你要用的是哪层

| 层 | 内容 | 什么时候用它 |
| --- | --- | --- |
| `@ds/atoms` | 16 件原子件（button/input/select/textarea/checkbox/radio/range/file-input/color-input/table/card/label/switch/tooltip/tabs/dialog） | 页面里任何一个控件 |
| `@ds/blocks` | 7 件复合件（`PageShell` `StatesKit` `RouteSkeleton` `StatusPill` `ConfirmDialog` `usePromptDialog` `Toast`/`toast-core`） | 空态、错态、不可用态、懒加载骨架、页面标题层级、确认/输入弹层、队列提示 |
| 宿主 | 业务组件、品牌资产、i18n、图标集 | 换个产品就不成立的东西 |

判定口诀：**换个产品还成立吗？** 成立往上走，不成立留宿主。
`site-mark`（封泥色）与 `icon`（lucide 适配出口）留在宿主就是这个道理。

两条由 blocks 钉死、不要在页面里重写的规则：

- **组件不拥有字符串**：`usePromptDialog(labels)` 的 `labels` 必填。国际化留在宿主 adapter 层，调用点签名不变。
- **颜色不单独表达含义**：`StatusPill` 的 `label` 必填；`unknown` 用虚线空心点，不许读成「没事」。

## 三条车道（先认清你在哪条）

自有系统的形态不是只有一种，硬用一条车道会得到「计划 0 个文件」这种假绿：

| 车道 | 起点 | 终点 | 用它的信号 |
| --- | --- | --- | --- |
| `--lane antd`（默认） | `import ... from 'antd'` | `@ds/ui` 按契约传参 | 项目里有 antd |
| `--lane native` | 页面里的 `<button>/<input>/<select>/<textarea>` | 本仓自研原子件（`@/components/ui/*`） | 项目里 antd 是 0 处，界面靠 Tailwind 手搓 |
| `--lane normalize` | 原子件的裸模式（`variant="bare"` / `unstyled` + 手写 className） | 有名字的配方（`recipe="icon.sm"`） | 接入已经做完，下一步是「让全站长一个样」 |

三条车道是**顺序关系**，不是三选一：先 `native` 把调用点收进接入面（零视觉），再 `normalize` 把皮肤收敛（有声明、有测量）。跳过第一条直接改皮肤，等于在 600 个手搓点上同时做设计决策。

antd 车道是**换实现**：属性要按契约重写（`children` → `label`、`type="primary"` → `variant="primary"`）。
native 车道是**换接入面**：只换标签、补 import，属性和 className 一个都不动，视觉必须恒等。

### native 车道为什么是「裸模式」

原子件默认会叠自己的底色/内距，直接换标签会把调用点本来就写好的尺寸覆盖掉（Tailwind 合并类解决不了 `h-10` 这种单向覆盖）。所以 native 车道的目标一律是原子件的**裸模式**：

```tsx
<button className="rounded-md p-2 hover:bg-muted" aria-label={t("sidebar.new")}>
  <Plus className="h-4 w-4" aria-hidden="true" />
</button>

// 换完（视觉一模一样：className 原样透传，Button 只多了一个 bare）
<Button variant="bare" className="rounded-md p-2 hover:bg-muted" aria-label={t("sidebar.new")}>
  <Plus className="h-4 w-4" aria-hidden="true" />
</Button>
```

裸模式是**过渡态**，它的价值是把 500+ 个手搓控件先变成「可观测、可统一改版的组件实例」，再逐页做视觉归一（去掉 bare、换成 `variant`/`size`）。所以台账里每个文件的 `bareDebt` 就是还没还的债，必须能算出来、能往下减。

### normalize 车道为什么必须有测量台

`p-2` 加一个 16px 图标 = 32×32；`h-8 w-8` + 居中 = 32×32。这两件事在 class 名字上完全不同，在屏幕上完全一样。
反过来，`rounded` 在本仓是 10px、`rounded-md` 是 6px —— 差 4px，读代码看不出来。

所以「归一」的判定权不在代码审查，在浏览器：

```bash
dsm measure-init      # 开台：探测入口样式、落 .dsm/measure/、回填 profile（一条命令，别手抄）
dsm visual            # 真 Chrome 量每个配方 + 每对「旧写法 → 配方」的 computedStyle
dsm visual --record   # 首轮记录基线（之后任何改动都会被比对）
```

`measure-init` 会自动打一次 CSS；仓的出口目录不是 `assets/`（自定义 `assetsDir`、`static/css/`）也能找对，
因为它按内容递归找那个唯一的 CSS，而不是按路径约定猜。

**声明值不能跨仓复制。** `ACCEPTED_DELTAS` 里的数是「按某个皮肤算出来的」：paas-tide 把 `rounded` 重定义成 10px，
同一个 `row.nav` 在那里差 -4、在默认皮肤的仓里差 +2。换仓就要用测量台现算，照抄只会得到「声明过期」的红。
皮肤没对齐时先问一句：是配方该跟本仓皮肤走，还是皮肤该跟契约走——这 5 个仓的结论是前者（`row.nav` 用 `rounded`）。

判定只有三种，第三种是红：

| 判定 | 含义 |
| --- | --- |
| `exact` | 逐字段相同：换了写法，没换长相 |
| `declared` | 差异**恰好**等于 `recipes.ts` 里 `ACCEPTED_DELTAS` 声明的值，且写了理由 |
| `MISMATCH` | 出现未声明的差异；**声明过期（写了差异但没发生）也算红** |

配方的单一事实源是仓里的 `src/components/ui/recipes.ts`（`RECIPE` / `STATE` / `RECIPE_FROM` / `ACCEPTED_DELTAS` / `LAYOUT_TOKENS`），
`dsm` 用 esbuild 直接读它，不复制、不二次维护。

**状态类不参与「吸收」**：带前缀的类（`hover:` / `focus:` / `active:` / `disabled:` / `placeholder:` / `file:` …）
只有**逐字出现在配方里**才算被吸收，否则整件报 `state-token-mismatch`。

理由很实在：测量台量的是静息态。调用点写的是 `btn.outline.xs` + `disabled:opacity-40`，
配方里没有这一条 —— 页面静止时长一样，按到禁用那一刻才少一层变暗，`exact` 判定和代码审查都看不出来。
所以这类差别的判定权只能交给人：要么把状态口径写进配方，要么保留原样。

## native 车道的四道闸

```bash
node packs/ds-migrate/bin/dsm.mjs init    --root <项目根>       # 写 .dsm/profile.json：别名 + 本仓自己的判据命令
node packs/ds-migrate/bin/dsm.mjs baseline --root <项目根>      # 记下「本来就有的类型错误」，之后只拦新增
node packs/ds-migrate/bin/dsm.mjs plan    --lane native --root <项目根> [--strict]
node packs/ds-migrate/bin/dsm.mjs migrate --lane native --root <项目根> [--file <rel>] [--dry]
node packs/ds-migrate/bin/dsm.mjs audit   --lane native --root <项目根>   # 工作区 == HEAD + 计划，逐字节
node packs/ds-migrate/bin/dsm.mjs verify  --lane native --root <项目根>   # 本仓 lint + 类型检查（基线比对）
```

四条规矩，缺一条就会产出「看着迁完了」的假绿：

1. **每个原生控件都要有归属**：要么换掉，要么在 `map.json` 的 `native.keep` 里写明理由。**现在 keep 表是空的**——`input`（含 text/password/email/search/number 全 type）、`textarea`、`select`、`checkbox`、`radio`、`file`、`range`、`color`、`<table>` 九类都有裸模式原子件接入面，页面不该再出现裸标签。仓级真例外（比如 lawcraw 用 radix 复合 select）写 `<root>/.dsm/profile.json` 的 `nativeKeep.<kind>`，理由必填，`--strict` 也就认这一条：带理由的显式例外退 0，没理由的残留退 3。
2. **`audit` 是硬不变量**：工作区文件必须逐字节等于「HEAD 那份 + 计划里的那些编辑」。多改一个 className 就算违约 —— 因为这一步的目的就是「不许顺手改视觉」。
3. **`verify` 用本仓自己的判据**，不是拿 ds 的 lint 去审别人的仓（那会报 `DS004 Button 没有 variant="bare"` 这种假错）。判据命令写在 `<root>/.dsm/profile.json` 的 `gates` 里。
4. **基线只拦新增**：仓里原本就有的类型错误记进 `baseline`，否则闸门永远红，所有人学会无视它。

## 什么时候用

- 存量系统要换皮肤 / 换组件库 / 统一交互。
- 某个页面 `import ... from 'antd'`，要清掉。
- 新页面要按契约写，先看看同类页面是怎么迁的。
- 要一份「还差多少、卡在哪、谁该动手」的报告。

**不要**用它：重做视觉设计、优化布局、新增组件（那是 `ds add` 的事）、改业务逻辑。

## 命令

```bash
node packs/ds-migrate/bin/dsm.mjs wire    --root <项目根>   # 第 0 步：接上组件库（atoms+blocks+tokens+alias+paths）
node packs/ds-migrate/bin/dsm.mjs scan    --root <项目根>   # 清点：哪些文件用了 antd、用了什么
node packs/ds-migrate/bin/dsm.mjs plan    --root <项目根>   # 出计划：逐元素动作 + 阻塞理由 + 工时
node packs/ds-migrate/bin/dsm.mjs migrate --root <项目根>   # 只改「全自动」的文件
node packs/ds-migrate/bin/dsm.mjs verify  --root <项目根>   # 改完能不能跑：lint + tsc 两道闸
node packs/ds-migrate/bin/dsm.mjs status  --root <项目根>   # 台账：每个文件停在哪一步
node packs/ds-migrate/bin/dsm.mjs report  --root <项目根>   # 出 Markdown 报告
```

加 `--json` 拿机器可读结果，`--dry` 只看不改，`--file <rel>` 只处理一个文件。

### 债务报表与归一的日常

```bash
dsm recipes                      # 债务表：13 个配方 / 多少控件已进配方 / 还有多少 distinct 写法没归属
dsm plan  --lane normalize       # 哪些裸控件可以自动归、哪些必须人看（表达式、没映射的写法）
dsm migrate --lane normalize --file src/components/X.tsx   # 单个文件推进（推荐粒度）
dsm audit --lane native          # 已迁移=逐字节；已归一=内容指纹
dsm verify                       # lint + tsc（只拦新增）
```

`dsm recipes` 的分母才是真正的进度：**配方之外仍在手写视觉类的 distinct className**。
它下降，才叫收敛；`bareDebt` 只下降而 distinct 写法不降，只是把债换了个名字。

## 三条硬规矩

1. **一个 prop 映射不到契约，整个文件就阻塞。** 绝不产出「一半 antd 一半 @ds/ui」的文件 —— 那种文件比重构前更难维护，而且两种皮肤会同时出现在一个屏幕上。
2. **引擎只负责产出改动，对不对不归它管。** 判定交给 `lint-ast`（用法契约）和 `tsc`（类型契约）。引擎说「迁完了」不算数，`verify` 绿了才算。
3. **结果全落台账** `<root>/.dsm/ledger.json`：状态、尝试次数、动作、阻塞项、闸门结果。幂等、只前进不回退，重跑不会重复改。

## 一次典型的活

```bash
# 1. 先看清家底
node packs/ds-migrate/bin/dsm.mjs scan --root ./my-app

# 2. 看计划，重点看「阻塞」那几行的人话理由
node packs/ds-migrate/bin/dsm.mjs plan --root ./my-app

# 3. 能自动的先让它跑（只动「全自动」的文件）
node packs/ds-migrate/bin/dsm.mjs migrate --root ./my-app

# 4. 立刻验，不要攒着
node packs/ds-migrate/bin/dsm.mjs verify --root ./my-app

# 5. 人处理阻塞项（见下节），再回到第 2 步
```

### 怎么处理阻塞项

阻塞项带**精确到行号的理由**，按理由分三类处理：

| 阻塞类型 | 例子 | 人要做的事 |
| --- | --- | --- |
| `unmapped-prop` 契约没这个 prop | `Input` 想传 `suffix` | 看契约有没有替代；没有就 `ds add` 加 prop，或改业务写法 |
| `no-contract` 契约没这个组件 | `Form` / `Form.Item` / `Tabs` | 按语义重写：`Form` → `FormField` + `Stack`，布局不是契约的事 |
| `unmappable-import` 语义不兼容 | `DatePicker` 收发 dayjs vs 契约收发字符串 | 在边界做一次转换，别把 dayjs 漏进契约 |

改完**重跑 `plan`**：文件不含 antd 用法就会被标成 `clean`，阻塞项清空，台账不再说谎。

## 迁移到底改了什么（对照）

```tsx
// 之前
import { Button, Space, Card, Typography } from 'antd';
<Card title="数据源">
  <Space direction="vertical" size="middle">
    <Typography.Text type="secondary">共 {rows.length} 个</Typography.Text>
    <Button type="primary">新建</Button>
    <Button danger>删除</Button>
  </Space>
</Card>

// 之后（引擎产出，未经人改）
import { Button, Card, Stack, Text } from '@ds/ui';
<Card title="数据源">
  <Stack direction="column" gap="4">
    <Text tone="secondary">共 {rows.length} 个</Text>
    <Button label="新建" variant="primary" />
    <Button label="删除" variant="danger" />
  </Stack>
</Card>
```

注意 `<Button>新建</Button>` 被收成 `<Button label="新建" />` —— 契约里按钮文案是 prop，不是 children。这是机械判断，所以引擎敢做。

## 契约演进也是这条流水线的产出

迁移中撞到「契约确实该有、但还没有」的 prop，走这条链，**不要**在业务代码里绕：

```bash
# 1. 改契约
$EDITOR contract/components/card.json
# 2. 重新生成（顺序不能反：gen 先，gen:antd 后）
node scripts/gen.mjs && node scripts/gen-antd.mjs
# 3. 看版本该不该动（会告诉你 major/minor/patch 和理由）
node scripts/contract-version.mjs diff
# 4. 认可就冻结
node scripts/contract-version.mjs snapshot 0.9.0
```

真实发生过一次：迁 `Servers.tsx` 时 `Card.title` 被判为「人决策」，据此给契约加了可选 `title`（渲染 `h3` + `aria-labelledby`），`diff` 判 minor，冻结 0.6.0，迁移随即放行。**流水线在反向驱动契约长大**，这是它跟一次性脚本最大的区别。

## 判定标准（别自我感觉良好）

| 说法 | 什么时候能说 |
| --- | --- |
| 「迁完了」 | 该文件 `status` 是 `verified`，且 `verify` 的 lint 与 tsc 都是 0 |
| 「这个项目干净了」 | `scan` 里所有文件 `antd[]`，`status` 汇总没有 `blocked` |
| 「契约够用了」 | 不是靠感觉：`plan` 里 `human` 类阻塞降到 0，才算够 |

## 反模式

- ✗ 手工把 `import 'antd'` 改成 `import '@ds/ui'` 然后逐个改 props —— 这就是引擎干的活，人做只会漏。
- ✗ 阻塞了就 `// @ts-ignore` 糊过去 —— 类型闸门就是用来拦住这个的。
- ✗ 为了让迁移过闸而放宽契约（比如把 `label` 改成可选但不加 lint）—— 契约是资产，迁就是负债。
- ✗ 不跑 `verify` 就宣布完成。

## 观测面（取数包）：组件自己上报结构，不靠页面埋点

原子件（`atoms/observe.ts` + `button/input/select/textarea/checkbox/radio/file-input/range/color-input`，`table` 只记结构不进交互事件）自带一个可插拔的 sink。**默认关闭**，`setObserver()` 之前零事件。

```ts
import { installDevObserver } from './components/ui/observe'
if (import.meta.env.DEV) installDevObserver({ app: 'wire' }) // 事件进 window.__DS_EVENTS 环缓冲
// 要推给 agent：installDevObserver({ app: 'wire', endpoint: '/__ds/events' })
```

三条硬约束（破一条就等于把观测面变成泄露面）：

1. **默认关闭**，没有「先采集后删」那套；
2. **只发结构**：`comp / evt / recipe / state / variant / size / outcome / propsKeys`（字段名，排序后）。**永不发**输入值、className 原文、节点文本；
3. **绝不抛错**：sink 炸了要吞掉，不能让点击变成异常。

为什么写在原子件里而不是页面里：页面埋点只记得「这个按钮点了」，记不到「它是哪个配方」。配方的使用频次、禁用态被反复点（`outcome: "blocked"`）、哪个字段被反复聚焦——这些是 agent 判断「哪个口径是死的 / 哪里在制造摩擦」的唯一依据。

## 审计的两种等价（提交前 / 提交后）

`dsm audit --lane native` 的承诺是「当前文件 == HEAD 版本 + 台账计划」，**这只在迁移还没提交时成立**。迁移一进 HEAD，HEAD 本身就是迁移结果，再重放算不出编辑，会对着正确的仓报「台账与代码不一致」。

现在的判据分两路：

| 情况 | 判据 | 依据 |
| --- | --- | --- |
| 迁移未提交 | `current == replay(HEAD, 计划)` | 逐字节重放 |
| 迁移已提交 | `current == 迁移时记下的 afterHash` | 产物指纹（migrate 时落的） |
| 历史台账无指纹 | 红，提示跑 `dsm audit --adopt` | 采纳后写指纹进台账，且仍受指纹管 |

`--adopt` 只在「HEAD 与工作区一致」时生效，记进 `ledger.rounds`，可追溯；采纳之后再改文件照样红——**采纳不是免检**。

### 「迁移产物 + 同一轮修错」怎么记账（`--adopt --reason`）

迁移跑完之后常常要顺手修错（典型：勾选被换成 `DsInput`，改回 `Checkbox`；或原子件已内含 `type`，产出标签不再外传）。这些改动**超出计划**，重放推不出来，归一指纹也推不出来。三条出路里只有一条是对的：

| 做法 | 结果 |
| --- | --- |
| 假装没发生，重跑 migrate | 台账没变，`audit` 一直红，人开始忽略红灯 |
| 伪造指纹 / 手改 ledger | 台账说谎，下次真漂移也发现不了 |
| `dsm audit --lane <lane> --adopt --reason "<为什么"` | 采纳工作区现状为新的基线，并把 `repair.reason` / `repair.beforeHash` / `ledger.rounds` 落盘 |

规矩：**没有 `--reason` 就只能采纳「HEAD 与工作区一致」的文件**；带非空理由才允许采纳 HEAD≠工作区 的现状。采纳后该文件仍受新指纹管——再动照样红，且能从 `repair.beforeHash` 看出被采纳的是哪一版。

`verify` 里 tsc/lint 通过不等于修错完成：改完必须重新 `verify` + `audit`，两个都绿才算这一轮闭账。

## 缺模块不是历史债（TS2307 / TS2688）

`baseline` 拒绝把「模块找不到」收进基线（退 3），`verify` 见到它就恒红，即使历史基线里有也不豁免。理由是一次真实事故：三个产品仓 + paas-tide 的 `web/node_modules/@finddatatechnology/chat-kit` 是一条指向 `/tmp/chatkit-shim` 的软链，重启即失，于是 5 条/2 条 TS2307 被记成「本来就错」，闸门全绿，而这几个 web 当时根本起不来。真包就在仓内 `packages/chat-kit`，只是没构建。

判断口径：`TS2307/TS2688` = 依赖不在位（补依赖 / 构建包 / 修软链）；其他 `TSxxxx` = 真正的存量类型债（可以记基线，不能挡住迁移）。

## 机械替换必须语义成立（atom-shape / 同模块两种写法 / JS 语法闸门）

迁移包最容易犯的错，是把「改写符合计划」当成「改写是对的」。审计、类型、配方三道闸门都只证明前者。lawcraw 一个下午连着撞了三次，所以现在有三条硬判据：

**① 原子件必须真的渲染对应原生标签。** 判据不是「文件里出现 bare/unstyled」，而是模块源码里真的有 `<button`、`<input`、`<textarea`、`<select`。存量仓常见的 `ui/select.jsx` 是 radix 复合控件（Select→Trigger→Content→Item），给它补个 `unstyled` 就放行，会把 `<select><option>` 换成复合控件，页面里剩下的一堆 `<option>` 谁都不认。这种情况报阻塞 `atom-shape`，**保持原生，交给人决定**。

**② 同一目标模块的不同写法要认成同一个模块。** 文件里已有 `@/components/ui/button` 时，引擎不能再写一条 `../components/ui/button`——同一个符号声明两遍，整文件编译不过。判定按解析后的文件比，注入时沿用文件里已有的写法。

**③ 原子件已经内含的属性不许再从外面传一遍。** `<input type="checkbox">` 换成 `Checkbox` 时把 `type="checkbox"` 一起带过去，看着「忠实于原文」，实际是重复语义：契约里 `CheckboxProps` 显式 `Omit<"type">`，于是每个勾选点都是一条 `TS2322`（实测 9 仓 200+ 条）。map 里用 `dropProps: ["type"]` 声明「这个属性归原子件所有」，引擎在实例上删掉它。判断口径：**属性归属也是契约的一部分**，不是文本搬运。

**④ 模块解析的扩展名顺序必须跟打包器一致**（Vite 默认 `.mjs/.js/.mts/.ts/.jsx/.tsx/.json`），脚手架也不许落一个会被既有同名文件遮蔽的模块（已有 `ui/select.jsx` 就不再落 `ui/select.tsx`，否则「判定看的文件」和「运行时加载的文件」不是一个）。

**JS 工程的编译闸门**：本仓没有 tsc 时，`verify` 用本仓 esbuild 对每个改过的文件 parse 一遍；`bin/esbuild` 是旧版二进制还是新版 node 壳都自动识别。没装 esbuild 则明说「跳过（不算通过）」并给出 `npm i -D esbuild`。

`verify` 还会打一行观测面状态：`观测面：4/4 个原子件已接线`。没接线的仓，页面跑起来一条结构事件都没有，「取数包」是空转的。
