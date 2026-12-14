# Tasks

> 本 proposal 承接 `runtime-profile-tiers-and-subagents` 5.3 暴露的 runner A2A 路径子会话计量缺口。**本轮只落 proposal + specs，不实现代码**；下列条目是后续实现的计划清单，全部未勾。

## 1. runner 上抛接缝

- [x]1.1 `agent-runner` 识别子会话回合收尾，把子回合事件（child/parent 会话与回合标识、prompt/completion/total tokens、model、outcome）打包上抛到平台计量通道；runner 自身不持历史账本。判据：单测合成子回合序列，断言上抛包带归属键与 token，且 runner 登记表不持久化子会话行。
- [x]1.2 派发子代理时把父会话 / 父回合标识登记为 dispatch 链接（形状同 cell 路径 `linkSubagentChild`），供归因三路径的 dispatch 分支取用。判据：无 upstream descriptor 时上抛包仍带 dispatch 父反链。

## 2. 平台落账接线

- [x]2.1 接收通道复用 `recordSubagentUsage()` 与 `resolveParentIdentity()`，写 v154 `subagent_usage_events`；归因 upstream → dispatch → none 三路径在 runner 路径同样生效。判据：单测覆盖三路径，none 空键落行并 warn。
- [x]2.2 父行不并子 token：runner 路径父回合 `pack_usage_events` 只计父会话自身，子会话花费独立成行。判据：合成父子序列断言父行不含子 token、子行 total = prompt + completion。
- [x]2.3 失败隔离：上报 / 落账失败不抛进父回合或子代理执行；缺口 warn 点名子会话标识。判据：注入 recorder 写入失败，断言回合执行不中断、子回合事件未被静默吞掉。

## 3. 真机双读数对账

- [ ] 3.1 在非主用户 cell 真跑一次父回合派发 3 个子代理；台账应有 3 行子行：`parent_session_id` + `parent_turn_id` 非 null、`agent_id` 为真实 agent（非 local/none）、`outcome=ok`。 **ENV-GATED**（非主用户 cell 真跑 + provider 侧对账，属真机/真数据轮）
- [ ] 3.2 父行与同 `turn_id` 的 usage_telemetry / provider 侧对账：Σ(子行 total_tokens) + 父行 total_tokens 与真数一致；三行子行 + 一行父行的实际数值与核对过程落本 change notes。 **ENV-GATED**（非主用户 cell 真跑 + provider 侧对账，属真机/真数据轮）

## 4. 口径对齐

- [x]4.1 runner 子代理的 `agent_id` / `pack_id` 取值口径与 cell 路径对齐（派发 descriptor vs runner 登记项），并在合同测试固定。
- [x]4.2 核对 runner 上抛通道与既有 fleet 事件通道不重复计数；同一子回合只落一条子行。
