# 迁移层：让 AI 改存量项目与增量项目的那套机制

**一句话**：`packs/ds-migrate` 把「import antd、凭记忆写 props」的代码，变成「import `@ds/ui`、按契约传参」的代码；能机械判断的它做，需要人判断的它阻塞并把理由精确到行号，全过程落台账。

它不是一个脚本，是**一条有状态的流水线 + 三个入口**（同一个引擎，三种 harness 适配）。

## 为什么是「包」而不是「脚本」

脚本的寿命取决于写它的人记不记得怎么用。这个包要活到下一个系统重写完，所以拆成这样：

```
packs/ds-migrate/
├── pack.json          清单：id / 版本 / 依赖的契约版本 / 三入口 / 闸门 / 三条原则
├── map.json           映射表（数据，不是代码）：组件改名、prop 改名、枚举映射、不可迁清单
├── lib/engine.mjs     引擎：TS AST 解析 + 文本区间编辑（336 行）
├── bin/dsm.mjs        六条命令（292 行）
├── mcp/server.mjs     MCP stdio 入口，零依赖（110 行）
└── SKILL.md           给 harness 里的 agent 看的工作手册
```

**映射是数据**，这件事决定了它的寿命：antd 加组件、契约加 prop，都是改 `map.json` 一个条目，不用碰引擎。引擎只会三件事——找要改的位置、按映射生成新文本、报告改不了的理由。

## 三个入口，一个判据

| 入口 | 谁用 | 怎么挂 |
| --- | --- | --- |
| CLI `dsm.mjs` | 人、CI、任何有 shell 的 harness | `node packs/ds-migrate/bin/dsm.mjs plan --root ./app` |
| Skill `SKILL.md` | Claude Code / Codex / Cursor 这类吃 skill 的 | 指到这个目录 |
| MCP `mcp/server.mjs` | 只吃 MCP 的客户端 | `{"command":"node","args":["…/mcp/server.mjs"]}`，六个工具 = 六条命令 |

三个入口共用 `dsm.mjs`，MCP 那层只做「跑命令 + 吐 JSON」，不许有第二套判定逻辑——协议适配层是这类系统最后一定烂掉的地方，干脆不让它有判断权。

## 六条命令与状态机

```
scan ──► plan ──► migrate ──► verify
  │        │         │          │
  └────────┴─────────┴──────────┴──► status / report（读台账）
```

文件状态（`<root>/.dsm/ledger.json`）：

| 状态 | 含义 | 谁能进 |
| --- | --- | --- |
| `new` / `scanned` | 刚扫过 | scan |
| `planned` | 有动作、无阻塞，等执行 | plan |
| `blocked` | 有至少一个阻塞项，**整文件不动** | plan |
| `migrated` | 改过，闸门还没全绿 | migrate |
| `verified` | 改过且 lint 0 / tsc 0 | verify |
| `clean` | 不含 antd 用法（本来就不用迁，或人已按理由重写完） | plan |

不变量：**幂等**（重跑不重复改）、**只前进**（不允许把 `verified` 降级成 `clean`）、**可自愈**（状态从「改过 + 闸门绿」这两个事实重推，台账被历史误写过也能修正）。

## 三条硬规矩（写进 pack.json，不是口号）

1. **一个 prop 映射不到契约，整个文件阻塞。** 半迁移的文件会让两套皮肤同屏出现，比重构前更难维护。
2. **引擎只产出改动，对不对不归它管。** 判定交 `lint-ast`（用法）+ `tsc`（类型）。引擎说「迁完了」不算数。
3. **结果全落台账。** 谁在什么时候改了什么、卡在哪、闸门几分，都能事后复盘。

## 实测（`legacy-demo`，4 个 antd 直连文件）

| 轮次 | 输入 | 结果 |
| --- | --- | --- |
| round 1 | 原始 antd 代码（`Button/Space/Card/Table/Tag/Typography/Input/Select/Switch/Form/DatePicker`） | 2 个自动迁移（**20 + 41 = 61 处编辑**），2 个阻塞（缺 label / Form+DatePicker 不可迁）；lint 0 / tsc 0 |
| 人处理 | 给 `Input/Select/Switch` 补 label；把 `Form+Form.Item` 按语义重写成 `FormField + Stack` | — |
| round 2 | 同上项目 | 4/4 收敛：3 verified + 1 clean，lint 0 / tsc 0，`migrate` 复跑 0 编辑（幂等） |

产物示例（引擎产出，未经人手）：

```tsx
import { Button, Card, Divider, Stack, Table, Tag, Text } from '@ds/ui';

<Card title="数据源">
  <Stack direction="column" gap="4">
    <Text tone="secondary">共 {rows.length} 个</Text>
    <Table rows={rows} columns={columns} rowKey="id" />
    <Button label="新建" variant="primary" onPress={…} />
    <Button label="删除" variant="danger" onPress={…} />
  </Stack>
</Card>
```

注意 `<Button>新建</Button>` 被收成 `<Button label="新建" />`：契约里按钮文案是 prop 不是 children——这是能机械判断的，所以引擎敢做。

## 它是怎么反向驱动契约长大的（真实发生两次）

流水线不是只消费契约，它会顶出契约的缺口：

| 撞到的阻塞 | 判断 | 契约动作 | 版本 |
| --- | --- | --- | --- |
| `Card.title` 被判「人决策」 | 卡片分组标题是通用语义，不是业务特例 | 加可选 `title`（渲染 `h3` + `aria-labelledby`） | 0.5.0 → **0.6.0**（minor） |
| `Text` 收 `共 {n} 个` 报 TS2322 | 契约把 children 卡成 `string` 太紧，逼业务写 `String(n)` | 放宽为 `ReactNode`，并给契约加 `compat:"widening"` 标注，让 semver 判 minor 而不是 major | 0.6.0 → **0.7.0**（minor） |
| `Input` 没有 `label`，而 `Select/Switch` 有 | 同一个表单三种贴标签方式 = agent 必然写错 | `Input` 加可选 `label`（可见 label + `htmlFor`），与另外两个对齐 | 0.7.0 → **0.8.0**（minor） |

这是这套东西跟「一次性脚本」最大的区别：**每跑一次真实迁移，契约要么被验证，要么被修补，要么被登记为不迁。**

## 顺手抓出的 5 个缺陷（都有证据，不是"顺手重构"）

1. **生成器互相踩**：`scripts/gen.mjs` 无脑 `rmSync(generated/)`，把 `gen-antd.mjs` 的产物（`react-props.ts` / `antd-theme*.json`）一起删掉。单跑 `ds gen` 后 tsc 立刻 14 个 TS2307。→ 改成只清自己的产物（白名单）。
2. **类型静默降级**：`gen-antd.mjs` 的 `typeOf()` 遇到不认识的契约类型返回 `unknown`，于是 `children?: unknown` 一路传到适配器，报出一堆与真因无关的 TS2322。→ 改为**遇到未知类型直接抛错，并列出合法取值**。
3. **契约有、代码无**：`FormField` 从第一版起就在契约里（含 a11y 条款），但 `adapters/` 里从来没有实现；适配器闸门对 `base:"self"` 直接 `continue`，所以没人发现。同类还有 `Checkbox` / `Pagination` / `Spinner`。→ 补齐 4 个实现；闸门改成「自有组件也必须在 adapters/ 里有 `export function`」。
4. **台账说谎**：人按阻塞理由改完后，文件不含 antd 用法了，`plan` 直接 `continue`，于是它永远停在 `blocked`、阻塞项也不清；后来又发现已 `verified` 的文件会被降级成 `clean`。→ 状态改为从事实推导（`attempts>0` + 闸门绿 = `verified`）。
5. **label 绑定错误**：`Input` 的 label 起初用 `<span id>` 包输入框，`htmlFor` 指到了 `span` 而不是 `input`，读屏拿不到字段名。→ 把 `id` 直接给到输入框。

## 边界（说清楚，不然会被当成万能）

- **不做视觉重设计**：它只换实现与调用方式，不改布局与信息架构。
- **不认识 HOC / memo 包一层**：遇到就整文件阻塞，宁可不动。
- **`dayjs` ↔ 字符串日期的转换点留给人**：契约收发字符串，antd 收发 dayjs；在哪个边界转是业务决定。
- **`Form` 不在契约里**：表单模型/校验不是设计系统的事，`FormField` 只是字段容器。
- **只迁 antd**：`map.json` 是数据，加 MUI / Element Plus 是加一份映射，不是重写引擎——但没做过就不吹。

## 下一步

拿真实存量项目跑第一轮：先 `scan` 出真实分布（多少文件、多少元素、多少不可迁），再决定是「按模块推」还是「按页面推」。判据是 `plan` 里 `human` 类阻塞的比例——它决定这套东西的自动化率上限。
