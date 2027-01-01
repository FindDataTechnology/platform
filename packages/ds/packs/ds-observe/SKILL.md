# ds-observe —— 用数据改 UI，而不是用感觉改 UI

这个包解决一个具体问题：**agent 改界面时，没有任何东西告诉它「改完到底好了没有」。**
截图能看出「变样了」，看不出「用户少点了两次、少报了一个错、空态不再出现」。

组件库把传感面做在适配器层（`adapters/react/telemetry.tsx`），于是每个用契约组件的页面天生会发结构事件。
这个包负责把这些事件变成 agent 能用来决策的数。

## 什么时候用

- 要改任何**已上线/已在用**的界面（改布局、改文案位置、换控件、修空态、修校验提示）
- 要重写存量系统的某个页面（配合 `ds-migrate`）
- 用户说「这里不太好用」「这个页面转化差」「把这块优化一下」，而你正准备直接动手

## 铁律（不满足就别声称做完了）

1. **改之前先取基线。** 没有 `before` 的改动，在这次交付里不算「优化」，只能算「改了」。
2. **before 与 after 必须同口径。** 同一份夹具/同一批交互/同一套事件，只改被测的那一处。
3. **两个数进交付证据。** 格式固定：`指标 before → after`，例如
   `Button.press[blocked] 3 → 0`、`Table.empty_shown 每页 2.1 → 0.4`、`FormField.error_shown 100% → 12%`。
4. **红跑的基线不接受。** 验收 FAIL>0 时产出的事件文件被 ingest 拒绝（`--force` 才能越过，且要写清理由）。

## 取数从哪来

| 场景 | 事件来源 | 命令 |
| --- | --- | --- |
| 组件库自己的夹具 | `node scripts/telemetry-spec.mjs` → `telemetry/browser-spec-*.jsonl` | `dso ingest telemetry/*.jsonl --run <label>` |
| 业务项目本地 | `DSProvider telemetry={{ sink }}` 里把 batch 写到文件（一行一条） | 同上 |
| 业务项目线上 | sink 打到你的收集端，导出成 ndjson | 同上 |

`sink` 只在注入时才工作；不注入 = 零流量。这是故意的：观测不能默认开着。

## 六条命令

```bash
# 1. 收事件并打标签（标签就是后面 compare 的抓手）
node packs/ds-observe/bin/dso.mjs ingest telemetry/browser-spec-*.jsonl --run settings-before

# 2. 看当前口径的报表
node packs/ds-observe/bin/dso.mjs report --run settings-before

# 3. 改完再取一次，然后对比 —— 这是唯一能证明「改动有效」的动作
node packs/ds-observe/bin/dso.mjs ingest telemetry/browser-spec-*.jsonl --run settings-after
node packs/ds-observe/bin/dso.mjs compare settings-before settings-after

# 4. 某个数不对劲时，回到原始事件
node packs/ds-observe/bin/dso.mjs query --component Button --event press --run settings-after --limit 50

# 5. 库里有哪些 run（交付前确认自己引用的 run 真的存在）
node packs/ds-observe/bin/dso.mjs status

# 6. 删掉一次废掉的基线
node packs/ds-observe/bin/dso.mjs drop --run settings-before
```

全部命令都支持 `--json`，给 agent 读。

## 报表里每个数的含义（口径固定，不许各自解释）

| 指标 | 定义 | 怎么用它决策 |
| --- | --- | --- |
| `render` | 组件挂载次数（= 页面上出现几处） | 查「组件用了但没事件」= 埋点没到语义点 |
| `pressOk / pressBlocked` / `blockedRate` | Button 点击里被 `disabled` 挡下的占比 | 高 = 用户想点但点不了，优先查禁用时机与提示 |
| `Table.empty_shown` / 空态率 | 空表真渲染的比例 | 高 = 页面大量时间在空态，空态的设计就是主界面 |
| `FormField.error_shown` / 错误提示率 | 错误提示真的渲染出来的比例 | 高 = 表单太难填，或者校验太早报错 |
| `violations` / 每千次挂载 | 组件收到契约外 prop / 非法 variant | **这是 agent 自己写的代码越界的传感器**，改了页面先看它有没有涨 |
| `scrubbed` | 被隐私规则擦掉的字段数 | >0 = 有人在发内容字段，要么改代码要么改契约，别放着 |

`compare` 会把带 `outcome` / `rowsBucket` 限定词的行单独列出来。
这一点很关键：`Button.press.total` 不变、但 `Button.press[blocked]` 从 3 变 0，才是真的修好了摩擦。

## 和别的 pack 怎么配合

```
ds-migrate  把存量页面换成契约组件（改之前）
ds-observe  取基线 → 改 → 再取 → 对比（贯穿全程）
tide        「实施岗」的交付证据里必须有 before → after 两组数
```

## MCP 挂载

```json
{ "mcpServers": { "ds-observe": { "command": "node", "args": ["<repo>/packs/ds-observe/mcp/server.mjs"] } } }
```

工具：`ds_observe_ingest` / `ds_observe_report` / `ds_observe_compare` / `ds_observe_query` / `ds_observe_status`。

## 常见错误（都真的发生过）

- **把同一份文件收两次**：所有计数翻倍，对比结果全是「+100%」。→ ingest 现在按文件指纹去重，重复文件报「已收过」。
- **拿一次红跑的产物当基线**：那时页面可能根本没渲染完。→ ingest 读同目录 `.meta.json`，FAIL>0 直接拒绝。
- **只看总量不看 outcome**：`press 5 → 5` 看起来没变化，其实是 3 次 blocked 变成了 3 次成功。→ compare 按 qualifier 拆行。
- **在自己的脚本里重算一遍指标**：口径一分叉，两个数就不可比。→ 只允许 `lib/aggregate.mjs` 算。
