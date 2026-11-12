## Why

生产事实（2026-11-12 18:5x 读拍板队列）：**报数落错岗位已从单岗扩为舰队级**——
漂移哨（fleet `fleet_1792959957980_1ei3ma`）连续三轮 `report_status` 成功返回，回执却是
「Report filed for post『书记』(fleet『个人幕僚团』)」，其声明槽位 `drift_hits` 被判
`UNRECOGNIZED (declared slots: none declared)`；主编（`fleet_1794458xxx`）同样中招，
`brief_digest`/`sources_covered` 全判未声明。队列里至少 2/3 岗的报数**静默丢弃**，
而 `add-personal-staff-fleet` 自己的书记也报过同一条（note `987c1662`）。

**这不是新需求，是实现违反了已有规格**。`agent-fleet-report-lane` 的
「报数归属按岗位解析」写明：权威信号 SHALL 是该回合自身的执行上下文，
优先级为 ①运行账本的在飞回合 ②该回合运行中任务的 `sourceTag` ③**回合自身的目标 preset**；
且「以上均不能唯一命中时…诚实拒收…SHALL NOT 猜测」，并显式禁止读运行时部署默认 preset。

`server/fleet-reports.js:116 resolveAttribution()` 的实际行为：

| 情形 | 代码行为 | 规格要求 |
|---|---|---|
| 恰好 1 个在飞舰队回合 | 采纳该回合 ✓ | ✓ |
| 恰好 1 条 running 且带 `sourceTag` 的舰队任务 | 采纳 ✓ | ✓ |
| **≥2 个在飞回合 / ≥2 条 running** | **掉到第 3 级，读 `ctx.currentPreset`** ✗ | 只许读"回合自身的目标 preset"，不许读运行时全局值；不能唯一命中就该拒收 |
| preset 命中 0 / >1 岗 | 拒收 ✓ | ✓ |

`ctx.currentPreset` 是**整个 cell 的一个全局值**（最后一次 `set_preset` / 最后跑的那个预设）。
而 2026-11-10 起该 cell 开了 `TASK_WORKER_MAX=2`：**两个 worker 同时跑两个不同舰队的岗**
成为常态，于是第 1、2 级同时失配，第 3 级拿着"别的岗的 preset"去匹配，
命中的自然是那个 preset 的岗位——**报数被记到正在用这个 persona 的另一个岗头上**。
时间点也吻合：单槽时代该症状只是零星单岗，双槽之后变成"舰队级"。
本 cell 还叠加了一层：我为了验收用 `set_preset` 切过 `user-preset-7`（书记），
所以那段时间所有并发回合的报数都往书记头上落。

## What Changes

- **删掉"全局 preset 猜测"这一级**（`agent-fleet-report-lane`）：
  当 ①、② 都不能唯一命中时，第 3 级 SHALL 只用**调用方自己的目标 preset**；
  若该值来源不可判定为"本回合自身"（并发回合 ≥2 且调用方未自报身份），
  SHALL 以 `attribution_ambiguous` 诚实拒收，SHALL NOT 用运行时全局 preset 兜底。
  拒收不是新语义：`recordReportRejection` 已把它落成回合事实（fix-fleet-report-delivery 1.1/1.2），
  所以"被拒"可观测、可归因，比"记到别人头上"好。
- **把身份随调用方传下去**（同一能力，第二部分）：成员私有 patch 由服务端写入、
  每个 worker 固定一个 persona，因此 bridge SHALL 在报数请求里带上它自己的
  `fleetId`/`memberId`（来自服务端写入的 patch，不是模型可编造的自由文本）；
  服务端 SHALL 校验该 pair 真实存在**且**其 persona 与调用方一致，然后直接采纳。
  这一条把第 3 级从"猜"变成"读到"，也是并发下唯一稳的解法。
- **不动**：槽位制、`a2a` 执行摘要降级、报数时间线读面、洪泛闸。

## Non-goals

- 不改 `resolveAttribution` 的 ①、② 两级与"多岗共用同一 persona ⇒ ambiguous"的既有纪律。
- 不引入"调用方随便指定 memberId 就认"的后门：第二部分的采纳必须过"服务端写入的 patch +
  pair 存在 + persona 一致"三关（与 `memberTokenFor` 同一条信任边界）。
- 不在本 change 里重算历史错记的报数（已落库的错归属保留并可见；要不要迁移是另一件事）。

## Impact

- 代码：`server/fleet-reports.js`（第 3 级收紧 + 新采纳入口）、`server/fleet-mcp.js`
  （`toolReport` 带上自身身份）、`server/routes/fleets.js:/report`（校验并采纳）、
  `server.js` 的成员 patch 组合（把 pair 写进 patch 的 env）。
- 行为：并发 cell 里报数**不再错记到别人的卡上**；拿不到身份时变成"本轮被拒（ambiguous）"，
  回合行里可见原因。单槽/单回合 cell 的行为不变。
- 风险点：若某部署的成员 patch 没带 pair，第 3 级会退化为拒收——所以第二部分必须与第一部分**同一版**发出，
  否则"静默错记"会换成"静默拒收"。
- 回滚：两个开关都局部，回滚只影响归属判定。
