## Why

`cron.js` 里能绑定目标的入口有两个，形状校验却只有一处：**传了 `tool` 时**要求 `prompt` 是 JSON 对象（`fix-cell-turn-throughput` 4.1 加的）。两个入口、其中一条分支，其余一律只做「最多一个目标」的计数检查：

```js
// addJob
preset:   isClusterTask ? clusterId : (preset ?? agent ?? tool ?? null),
targetType: isClusterTask ? "cluster" : agent ? "a2a" : tool ? "tool" : "persona",
// updateJob（rebind 分支）
} else { task.targetType = "persona"; task.preset = preset ?? null; }
```

于是形如 `server::tool` 的工具引用写进 `preset`、又没带 `tool:` 时，记录被归成 `persona`，`preset` 保留原值。作业建得成功、列表里长得正常、`pause`/`resume` 全都工作，每次触发才在执行期抛 `Unknown agent preset: <那个工具名>`。同族于「写面不许产出执行面不认的形状」：创建面放行、执行面拒绝，而两边各自都自洽。

## 这份变更的证据是「形状不合法」，不是「产线上已经这么错过」

我最初把账本里 12 条 `source=cron` 的 `Unknown agent preset: websearch::web_search` 当成这条路的证据。**查下去发现是错的，必须写在这里**，否则下一轮会照着错的病根修（判据读法：先问这道错是哪一层抛的，再问它是谁造出来的）。

按成员类型把账本拆开（cell `1da519d4c1c0bf89`，2026-11-14T17:00Z 取数）：

| 类 | 成员 `target_kind` | 条数 | 真因 |
|---|---|---|---|
| A | `persona`，目标已不在 roster（`company-ceo`/`xb-policy-scout`/`user.preset-2`/`ticket-*`/`if-sentinel`/`ob-*`/`walkthrough-reader`） | 18 | 目标死了；`reconcileFleet` 的 `!target.alive ⇒ pauseJob` 是这条链的守卫，2026-11-04T22:35–22:38 一次集中爆发后再无 |
| B | `tool`，目标 `websearch::web_search` | 12 | **池认领了工具任务**：`preset` 恒等于工具引用，于是「有没有 preset」这条间接判据对它永远为真，worker 按工具名 spawn 子进程 ⇒ 运行期报 unknown preset。已由 `eb378d6e0`（2026-11-13T03:25Z，`fix(pool): 池不再认领工具目标`）修掉并上产（该提交是在役基线 `9fa2f7cfe` 的祖先），提交说明点名的正是 `job_1794224747477_wjg1rw` 与「累计 8 次 / 最后一次 2026-11-13T03:05:44Z」 |
| C | 形如 `preset: "server::tool"` 且 **`tool` 缺省** | **0** | 本变更要堵的形状。产线上**一条都没有**；`grep -rn "preset:.*::"` 在 `cron.js`、`server/`、`server.js`、`spiders/*/manifest.yaml` 也是零命中 |

所以这份变更的性质是**不变量守卫**，不是事故复盘：它防的是一个外部调用方（`POST /api/cron/jobs` 直传 `req.body.preset`，或 WS `cron_add`）或一次手误就能造出来的、建得成功却每轮必败的作业。B 类那 12 条已经不需要我们修——它们是我误引的。

## What Changes

- `cron.js` SHALL 用**同一份**判据在两处拒绝「像工具引用」却没有 `tool:` 的 `preset`（字符串含 `::`）：`addJob`（创建）与 `updateJob`（改绑）。
- 编辑面 SHALL 同样受本判据约束：一条健康的作业 SHALL NOT 能被改绑成执行面不认的形状。这是「创建面校死的约束在编辑面被绕过」那一族问题里成本最低的一次收口。
- 判据 SHALL 只依赖 `::` 这一条硬事实：运行期 roster 的 persona id 只允许 `[a-z0-9-]`，`::` 不是合法字符，因此不会误伤真实岗位（`policy-brief`、`user.preset-7` 都在用例里）。
- `tool` 已给的路径 SHALL 保持现状（`targetType: "tool"`、`prompt` 须是 JSON 对象）；集群岗（`clusterId`）与 a2a（`agent`）SHALL NOT 受影响。
- 拒绝 SHALL 发生在绑定那一刻，SHALL NOT 留到执行期。

## Impact

- 受影响规格：`cron-module`
- 受影响代码：`cron.js`（新增 `assertPresetShape()`，`addJob` 与 `updateJob` 各调用一次）
- 不受影响：`tool` 路径的既有 JSON 校验、集群岗、a2a、`server/tool-turn.js` 的解析、`server/worker-slots.js` 的池判据
- 风险：两处新增绑定期拒绝，都是「今天必然每轮失败」的形态；活路径零变化（9 例覆盖，含反向三例）
- 与 `fix-handoff-to-dead-post` 的关系：那个变更问「这个岗位还活着吗」；这个问「你写的这个字段根本不是一个人」。判据不同、能力不同，故分开建
- 与 `eb378d6e0`（B 类）的关系：那条已修已上产，本变更**不重复**它；两者一个是执行层（谁认领了任务），一个是写入层（作业被写成什么形状）
