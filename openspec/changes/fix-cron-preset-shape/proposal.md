## Why

`cron.addJob` 只有一条目标形状校验：**传了 `tool` 时**要求 `prompt` 是 JSON 对象（`fix-cell-turn-throughput` 4.1 加的，防「确定性配置错每轮都失败」）。**没传 `tool` 时它什么都不校验**，于是：

```js
preset: isClusterTask ? clusterId : (preset ?? agent ?? tool ?? null),
targetType: isClusterTask ? "cluster" : agent ? "a2a" : tool ? "tool" : "persona",
```

调用方把 `server::tool` 形状的工具引用写进 `preset`、又没带 `tool` ⇒ `targetType` 落成 `persona`，`preset` 是 `websearch::web_search`。这条作业建得成功、列表里长得正常，每次触发都在执行期抛 `Unknown agent preset: websearch::web_search`。

**产线证据**（cell `1da519d4c1c0bf89` 的 `member_turn_events`，8062 行）：

- `source=cron`、无 `edge_kind`、错误 `Unknown agent preset: websearch::web_search` —— **12 条，最近 2026-11-13T03:05:45Z**。
- 同一形态在更早一批里还有 `if-sentinel` 3、`ticket-resolve` / `ticket-triage` / `user-preset-2` / `walkthrough-reader` 各 2。

**仓库里找不到生产者**：`grep -rn "preset:.*::"` 在 `cron.js`、`server/`、`server.js`、`spiders/*/manifest.yaml` 里零命中。也就是说这 12 条来自**仓库之外的调用方**——`POST /api/cron/jobs`（`routes/cron.js` 直接把 `req.body.preset` 透传给 `addJob`）或 WS 的 `cron_add`。这条事实把修法钉死了：**不能在某个调用点上补，因为调用点不在我们手里；只能让创建面自己拒绝这个形状。**

这与 `fix-handoff-to-dead-post` 修的四条入口**不是同一个问句**：那四条问「这个岗位还活着吗」（写入的是**正确的**形状、目标已死），这里问「你写的这个字段根本不是一个人」（目标是活的还是死的都无关，形状本身执行面不认）。同族于「写面不许产出执行面不认的形状」：创建面放行、执行面拒绝，而两边各自都自洽。

## What Changes

- `cron.addJob` SHALL 在 `tool` 未给时拒绝「像工具引用」的 `preset`：形如 `server::tool`（含 `::`）的字符串 SHALL 以带修法的结构化错误拒绝，SHALL NOT 静默归成 `persona`。
- 判据 SHALL 只用到 `::` 这一条硬事实：runtime roster 的 persona id 只允许 `[a-z0-9-]`，`::` 在 persona id 里不是合法字符，因此不会误伤真岗位。
- `tool` 已给的路径 SHALL 保持现状（`targetType: "tool"`、`prompt` 须是 JSON 对象）——本变更只补「该走 tool 却走成 persona」这一种错。
- 拒绝 SHALL 发生在创建时（`addJob` 内），SHALL NOT 留到执行期。

## Impact

- 受影响规格：`cron-module`
- 受影响代码：`cron.js`（`addJob` 的目标形状校验）
- 不受影响：`tool` 路径的既有校验、集群岗、a2a、`server/tool-turn.js` 的解析（它按 `job.preset` 解析，形状对的时候一切照旧）
- 风险：一处新增创建期拒绝。被拒的作业今天每一轮都失败，所以「改成立刻拒绝」不减少任何有效工作。
- 与 `fix-handoff-to-dead-post` 的关系：那个变更收口「目标死了」，这个收口「字段写错了」。两者都复用同一条纪律——创建面不与执行面分叉——但判据不同、能力不同，故分开建。
