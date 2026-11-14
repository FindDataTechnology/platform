# attribute-turn-by-session

## Why

常务岗（以及所有舰队岗位）的「自报身份」通道只在 `carrier=cell`（platform 进程内）成立。
实测（用户本人 cell，2026-11-14）：

- 近一小时回合按 carrier 统计：6 次 `cell`，其余十余次 `worker-1…9`（agent-runner）。
- `platform-*` pod 的 `/data/cells/<id>/dsh/profiles/platform/member-user-preset-2/mcp.patch.yml`
  存在，带 3 行 `X-Fleet-*`；**三个 runner/demo pod 里该路径不存在**。
- runner 的 profile 是 `/opt/dsh-home/profiles/platform/`，只有 6 行 `cordis.patch.yml`，
  `X-Fleet` 命中 0，也没有 `serverName: fleet` 段。
- runner 的 MCP 面走 `mcpEntry(name, {url, token})`（streamable-http 到网关），**不是 stdio**；
  其 home 由 `materializePackHome` 按 `podKeyFor(packId)` 生成，**N 个成员共用一份**
  （源码注释写「one shared home」）。而舰队成员是 persona 岗位（自定义 preset，packId 为空），
  所以同一个 pod 里的成员**跨舰队**。

结论：在 worker 车道上，header 通道没有落点（无成员私有 patch），env 通道也没有落点
（http 形态 + 共享 home 装不下 N 个身份）。于是 `resolveAttribution` 只剩「唯一在飞回合」一级
可用——**而多并发正是 worker 存在的理由**，409 因此是结构性的，不是偶发。

后果：常务岗在 worker 车道上每轮都读不到队列，按纪律停手、如实报「队列不可读、零裁决」。
这与「模型不干活」不可区分，会把排查方向带偏（本轮已经带偏过一次）。

## What Changes

归属判据从「请求携带的身份」改为「**服务端已知的回合**」：平台起回合时知道本轮属于哪个
岗位，本来就持有真值（`server/fleet-runs.js` 的 `open` 句柄带 `turnId`/`fleetId`/`memberId`/
`sessionIds`，且已有 `bySession: sessionId → turnId` 索引）。

1. 平台在注入岗位身份行时，同时注入一枚**本轮专属、服务端生成**的回合令牌
   （`【集群岗位身份】…; turn_token=<nonce>`），存进该回合句柄；令牌随回合结束失效。
2. `fleet` MCP 的读/写决策类工具接受一个 `turn_token` 参数，随请求回传；服务端以它
   反查回合句柄 → 岗位。**这是服务端写入、只送到本轮运行时**的值，强度与既有 header 通道同级。
3. 归属优先级变为：① `turn_token`（新，跨 carrier 都成立）② 自报身份 header ③ 唯一在飞回合
   ④ 唯一运行中任务 ⑤ 本回合 preset。任一不能唯一命中，仍诚实拒收（不猜）。
4. `turn_token` 缺失或过期时行为**与今天完全一致**——这条改动是纯增强，不改变任何既有判据。

## Alternatives considered

- **让 runner 也物化成员私有 patch**：否决。home 按 pack 共享，一份 patch 装不下 N 个身份，
  写谁的都是冒用；且 pod 内成员跨舰队。
- **把 fleet 面改成逐 runtime stdio + 成员 env**：否决。要动 `SHARED_SATELLITE_SERVERS`
  共享名单与 runner 的 mcp 行组装，影响面远超本问题；且 stdio 形态下 env 仍是 per-pod 共享。
- **模型自报 memberId**：否决。可伪造，与既有「SHALL NOT 采信调用方指定的岗位 id」冲突。

## Impact

- Affected specs: `agent-fleet-report-lane`（归属解析）、`agent-fleet-decision-delegate`
- Affected code: `server/fleet-runs.js`（令牌生成与索引）、`server/fleet-reports.js`
  （`resolveAttribution` 新增第一优先级）、`server/routes/fleets.js`（七处转发）、
  `server/fleet-mcp.js` + `fleet-mcp-hints.js`（工具参数与解析）、
  岗位 prompt 模板（inject 处；存量 9 支舰队的成员 prompt 需要一次数据更新）
- 验收判据：在 worker 车道上跑一轮常务岗，`member_turn_events.detail` 出现
  `"source":"turn-token"`；并发两轮以上时 `decision_queue` 0 次 409。
