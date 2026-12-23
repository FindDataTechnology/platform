# 传感面（OBSERVABILITY）—— 组件库给 agent 的那一面

> 一句话：组件不只是「画出来的东西」，它还是**量测点**。
> 每个页面都经适配器渲染，所以把感应埋在适配器缝里，覆盖率就等于覆盖率本身 —— 业务代码一行都不用改。

## 为什么做这件事

我们要用这套组件重写存量系统，而重写与迭代的执行者是 agent。agent 改界面的老问题是：
**它能改，但改完不知道自己改好没好。** 截图只能证明「变样了」，证明不了：

- 那个一直点不动的提交按钮，点不动的次数到底下降了没有；
- 那个空表格，用户是不是大部分时间都在看它；
- 那个错误提示，是校验太严还是表单太难填；
- agent 自己写的代码，有没有偷偷用契约里不存在的 prop 或 variant。

这四件事，用事件就能答。所以组件库自带传感面，而不是等埋点平台来接。

## 埋在哪：适配器缝，不是业务代码

```
业务页面  →  adapters/react/index.ts（withTelemetry 一层）  →  commodity/patterns  →  antd
                     ↑ render / violation 统一在这里发            ↑ 交互事件在语义点发
```

三条理由，按重要性排：

1. **必经之路。** DS007 禁止业务直连 antd，所以每个组件实例都过这一层；埋在业务代码里就一定会漏。
2. **业务零改动。** 迁移工具（`packs/ds-migrate`）不需要顺手加埋点，也就不会「迁了一半忘了埋」。
3. **同版本演变。** 事件字典由 `contract/telemetry.json` 生成成 `generated/telemetry.ts`，契约变、埋点面跟着变，不会漂。

只有「这一下代表什么」必须由组件自己判断 —— 所以 `press/toggle/pick/open/close/...` 写在组件里，
`render/violation` 统一写在 `withTelemetry` 里。

## 采集什么、不采集什么

| 发出去 | 例子 |
| --- | --- |
| 组件名、事件名 | `Button / press` |
| 受控枚举 | `outcome=blocked`、`size=md`、`status=error`、`page=2` |
| 分桶 | `durationMsBucket=16-50`、`rowsBucket=100-999` |
| prop 名清单 | `propsKeys=label,onPress` |
| 匿名会话 | `sid`（启动时随机，非用户标识） |
| 路由模板 | `screen=/settings`（不是真实 URL，不带 id/query） |

**永不发出去**：`children / label / placeholder / value / text / title / message / description / url / path / email / name / content / html / query / input`
（`DENY_FIELDS`，16 项）。这不是靠自觉：字符串字段必须过 `SHAPE = /^[\w:./*<>@#+-]{1,64}$/`，
中文与任何非 ASCII 一律被擦掉并计入 `scrubbed` —— **「把用户输入当字段发出去」在实现上做不到**。

默认**关闭**：没有 `DSProvider telemetry={{ sink }}` 时全部空操作。静态渲染、闸门、demo 零流量。

## agent 怎么用（闭环）

```bash
node scripts/telemetry-spec.mjs                                   # 1. 取基线（或业务侧 sink 落盘）
node packs/ds-observe/bin/dso.mjs ingest telemetry/*.jsonl --run fix-empty-before
#   …… 改代码 ……
node scripts/telemetry-spec.mjs
node packs/ds-observe/bin/dso.mjs ingest telemetry/*.jsonl --run fix-empty-after
node packs/ds-observe/bin/dso.mjs compare fix-empty-before fix-empty-after
```

对比输出就是交付证据，格式固定：

```
  Button.press[blocked]      3 → 0      (-3, -100%)
  Table.empty_shown.total    2 → 0      (-2, -100%)
  blockedRate  75.0% → 0.0%
```

铁律（写在 `contract/telemetry.json` 的 `agentContract` 里，也写进 `packs/ds-observe/SKILL.md`）：
**任何「优化 UI」的改动必须先取改动前数据，改后同口径再取一次，两个数进交付证据；没有前值视为没做完。**

## 三个机制，都是被真实失败逼出来的

1. **事件诚实性**：契约里 `events` 只放真的会发的（当前 13 个）；还没落地的进 `planned` 并必须写清理由
   （当前 5 个：Select/DatePicker 的面板开关语义未确认、Table 的分页/排序/行点击因契约不带这些维度）。
   `gen.mjs` 强制「events 与 planned 不许重叠、planned 必须写理由」——否则就会出现「声明了永远不发」的假契约。
2. **重复 ingest 去重**：两个 jsonl 一起被 glob 进来时所有计数翻倍，报表全是 `+100%`，而报表看起来完全正常。
   现在按文件指纹记账，重复文件直接跳过（`telemetry/ingested.json`）。
3. **红跑的产物不许当基线**：验收 FAIL>0 时页面可能根本没渲染完，拿它当 before 会得出「优化了」的假结论。
   `telemetry-spec.mjs` 每次落 `*.meta.json`，`dso ingest` 读到 `fail>0` 直接拒。

## 验证（都是真跑的）

| 闸门 | 判据 | 结果 |
| --- | --- | --- |
| `check-telemetry.mjs` | 契约声明 ↔ 适配器实发**双向**对账；字段∈字典；denylist 扫描 | 17 组件 / 13 声明 / 13 实发 / 19 字段，绿 |
| 同上·红对照 | 给 Tag 加一个假的 `hover` → 必须报「永远不会出现在报表里」 | 1 项红 ✓；emit 塞 `value` → 3 项红 ✓ |
| `telemetry-spec.mjs` | 真 Chromium 真点击，19 条断言（含「输入的字面值不出现在任何事件里」） | 19 PASS / 0 FAIL |
| 同上·红对照 | 不注入 sink，同一批交互 | 0 事件 ✓（证明流量来自注入，不是夹具自造） |
| `check-observe.mjs` | 手写已知事件集跑真 CLI，18 项数值断言 + MCP 协议 | 全绿 |

当前基线（`demo-react/telemetry-spec`，40 条事件）：

```
组件          挂载   事件        交互事件：Button.press×5 · Modal.close×2 · Table.empty_shown×1 · …
Button          6     5         摩擦：press ok=4 blocked=1（blockedRate 20.0%）
Table           1     1         空态：1 次渲染 / 1 次空态（100.0%）
FormField       1     1         错误提示：1 次 / 1 次（100.0%）
Modal           1     3         契约越界：1 条（夹具故意写了 variant="huge"，属预期）
…（17 个组件）                   隐私擦除：0
```

## 它和 tide 的关系

`tide` 的**实施岗**（`tide-coding-roles`）本来就写着「做 UI 必读 tide-components-contract」。
传感面补齐的是那句话缺席的后半段：**不只是「按契约写」，还要「用数据证明写对了」**。
推荐接法：实施岗的交付证据模板里加一行

```
观测：<组件>.<事件>[<限定词>] <before> → <after>   （命令：dso compare <before-run> <after-run>）
```

没有这一行的 UI 改动，视为**只到展示层**，不算完成 —— 这与「功能完成必须到用户可见面可跑」的口径一致。

## 已知缺口（写在明处，不假装完整）

- `Select` / `DatePicker` 的 `open` 事件仍是 `planned`：antd 6 的面板开关回调语义要实测确认，未确认前不声明。
- `Table` 的 `page_change` / `sort` / `row_press` 是 `planned`：当前 Table 契约不带分页（`pagination={false}`）、
  未暴露排序与行点击。要落地得先扩契约，属于契约变更（要走 semver）。
- 事件只覆盖「组件级」语义。页面级漏斗（比如「保存成功」）需要业务在 sink 之上自己加，组件不猜业务含义。
- 线上采集端不在本仓：这里只保证**发得出来、发得干净、口径统一**。
