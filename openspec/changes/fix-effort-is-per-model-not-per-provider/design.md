## Context

三个事实叠在一起才出这次故障：

1. 偏好按 provider 存：`llm.effort.<provider>`（`server/agent-session.js` `persistEffort`）。
2. profile 构建时把它投影成路由级字段：`dsh-profile.js` 的
   `if (level) p.reasoning = level;` → 落盘为 `providers.<id>.reasoning`。
3. pi-ai 的路由级 `reasoning` 在**请求组装**时生效，早于任何运行期校验；而
   `switchModelTo` / `switchEffortToInner` 的校验只覆盖"此刻是否要切换"。

所以两道运行期防护是对的、也是无效的：**默认值不经过它们**。

## Decisions

### D1：级别不进 profile，只进选择

删掉 `p.reasoning = level`。级别随 `model/set`（或无 live 控制时的初始化 `effort`）下发。
理由：这是唯一能让"级别 ↔ 模型"成对出现的位置；写进 profile 等于把一个**逐模型**的属性
提升成**逐路由**的默认值。

代价与核对：无 live `model/set` 的老运行时靠 `restart({effort})` 携带（既有路径，逐字节不变）。

### D2：持久化按模型寻址，旧键只做迁移

- 写：`llm.effort.<provider>.<model>`。
- 读：先 `llm.effort.<provider>.<model>`，缺失才回退 `llm.effort.<provider>`；
  回退值**必须过闸门**，通过后 SHALL 迁移写成新键。
- 旧键保留不清（迁移成本为零时不必冒险改历史）；新写入不再碰它。

### D3：闸门放唯一咽喉，而不是每个调用点

`server/effort-gate.js` 导出纯函数 `declaredLevels / effectiveEffort / effortWasDropped`；
`DshBridge.setModel` 与 `restart` 在下发前调用它（宿主侧所有模型切换都经过这两个方法）。
调用点各自再判一次是可以的（快速失败、少一次 IPC），但**不能只有调用点判**——
本次故障正是因为有一个位置没人判。

### D4：丢弃要命名

丢弃时通过既有 notices 通道记一条 `thinking level 'high' not supported by <model> — dropped`，
并清除持久化值。判定本身是纯函数，日志不是判据——测试断言返回值，不断言日志文本。

## Risks / Trade-offs

| 风险 | 判据 / 缓解 |
|---|---|
| 删掉路由级级别后，某些老运行时不再带 thinking | 老路径靠 `restart({effort})`，本 change 不改它；且 `providerDefault` 语义本就存在 |
| 旧键迁移把不该带级别的模型带上 | 迁移前过闸门；不通过就丢弃 + 清除 |
| 多个写入点漂移 | 闸门是纯函数，`setModel`/`restart` 是唯一咽喉；新增调用点无需记得判 |
| 用户看到"我设了 high 但没生效" | 丢弃留痕 + 自愈清除，偏好面板读到空值即真实状态 |

## Migration Plan

1. 部署后首个请求周期内：旧键在读取时被迁移为该模型的键（仅当该模型声明该级别）。
2. 无需数据迁移脚本；`llm.effort.<provider>` 留作历史。
3. 回滚：镜像回退。旧键仍在，行为回到"路由级默认"（即故障形态），故回滚只用于止损。

## Open Questions

- 偏好面板是否要展示"按模型"的级别（当前面板是 provider 粒度）。本 change 不改 UI；
  但 API 读面已能分辨（`llm.effort.<provider>.<model>` 存在即该模型有显式选择）。
