## MODIFIED Requirements

### Requirement: 报数归属按岗位解析且 a2a 岗位诚实降级

报数归属 SHALL 由服务端从回合执行上下文解析（persona 岗位按当前 preset、cluster 岗位按 clusterId 定位唯一岗位），调用方 SHALL 不能指定任意岗位 id 代报。a2a 岗位因无法调用本 cell 工具，其 latest 视图 SHALL 由最近一次执行结果生成执行摘要并明确标注为非自报。

归属解析的**权威信号 SHALL 是该回合自身的执行上下文**，SHALL NOT 是运行时部署默认 preset——运行时默认 preset 按设计不由定时车道移动，读它会让驻留（parked）回合的归属必然失配。权威信号按优先级为：

1. **本轮专属的回合令牌**（服务端在起回合时生成、随该轮的身份行注入，只送到该轮运行时；调用方回传后由服务端反查回合句柄定位岗位）：该令牌命中一个在飞回合时采纳；
2. **调用方随请求自报的岗位身份**（由服务端写入成员私有 patch 的 `fleetId`/`memberId`，非模型可编造的自由文本）：该 pair 真实存在且其 persona 与调用方一致时采纳；
3. **运行账本的在飞回合**（该回合已在执行、尚未收尾）：其岗位标识即真岗位；
4. **该回合的运行中任务记录**：其 `sourceTag` 的岗位标识即真岗位（舰队回合逐岗位物化，sourceTag 由服务端自己写入，调用方无法伪造）；
5. **回合自身的目标 preset**（任务携带值 / 驻留值）：匹配唯一 persona 岗位时采纳。

以上均不能唯一命中时，沿既有纪律诚实拒收（多个岗位共用同一 persona ⇒ ambiguous；无命中 ⇒ not-a-member），SHALL NOT 猜测、SHALL NOT 采信调用方指定的岗位 id。

**并发下的收紧**：当同时存在两个及以上的在飞舰队回合或运行中舰队任务时，第 5 级的 preset 值 SHALL 只在其来源可判定为「本回合自身」时使用。运行时的全局当前 preset（cell 级最后一次切换值）SHALL NOT 作为归属依据；来源不可判定时 SHALL 以 `attribution_ambiguous` 拒收并把候选岗位写进原因。

身份行携带令牌时，SHALL 同时说明其用法（调用舰队工具时把该值原样填进 `turn_token` 参数，且这是服务端为**本轮**写入、不得改写或自编）；不带令牌的轮，身份行与提示 SHALL 与今日逐字相同。用法说明 SHALL 落在起轮的提示组装处，SHALL NOT 依赖各岗位的提示词模板（模板按岗位存在，新建岗位不会自动带上它）。

归属通道 SHALL 独立于执行载体（`cell` 与 `worker` 两种 carrier）：凡由服务端起回合的执行路径，SHALL 都能凭第 1 级或第 2 级信号唯一确定岗位。SHALL NOT 存在「只在某一种 carrier 上成立」的归属通道——成员私有 patch 只在 cell 侧物化，而 worker 侧按 pack 共享一份 home（N 个成员跨舰队共用），因此第 2 级在 worker 上结构上不可用，第 1 级 SHALL 在该路径上承担归属。

#### Scenario: 服务端归属解析

- **WHEN** persona E 以「电商部」岗位身份执行回合并调用 report_status
- **THEN** 报数归属「电商部」岗位，即使请求未携带任何岗位标识

#### Scenario: a2a 执行摘要降级

- **WHEN** a2a 岗位完成一次回合
- **THEN** 其 latest 视图呈现由该回合结果生成的执行摘要，且视图标注「非自报」

#### Scenario: 驻留回合按在飞回合归属

- **WHEN** 一个 persona 岗位以驻留（parked）方式执行回合，其 persona 组合与运行时部署默认 preset 不同
- **THEN** 该回合调用 report_status 的报数归属该岗位本人，而非运行时部署默认 persona 对应的岗位

#### Scenario: 运行时默认 persona 与岗位不同不致拒收

- **WHEN** 某 cell 的运行时部署默认 preset 指向另一个 persona，而本回合岗位的 persona 是驻留挂载的
- **THEN** report_status 正常受理并归属本回合岗位，SHALL NOT 返回「not a member of any fleet」

#### Scenario: 多岗位共用同一 persona 仍诚实拒收

- **WHEN** 同一 persona 持有多个岗位，且运行中任务记录无法唯一确定本回合岗位
- **THEN** 报数被拒并说明归属歧义，SHALL NOT 任选其一记入

#### Scenario: 两个岗位并发跑时不自报身份则拒收（2026-11-12 生产）

- **WHEN** 同一 cell 上有两个岗位的回合同时在执行（双 worker），某回合调用 report_status 且未自报岗位身份
- **THEN** 报数 SHALL 被拒（`attribution_ambiguous`），原因里列出候选岗位；SHALL NOT 记到运行时全局 preset 对应的那个岗位上

#### Scenario: 并发下自报身份即可正确归属

- **WHEN** 某 worker 的成员私有 patch 带有 `fleetId`/`memberId`，其回合调用 report_status 并随请求带上该 pair
- **THEN** 报数归属该 pair 对应岗位，即使此刻还有另一个岗位的回合在跑

#### Scenario: 自报身份必须是服务端写入的那一对

- **WHEN** 调用方自报的 pair 不存在，或其 persona 与调用方不一致
- **THEN** 该自报被忽略并按其余优先级继续解析（不得凭自报把报数记到任意岗位）

#### Scenario: worker 车道凭回合令牌归属（2026-11-14 生产）

- **WHEN** 一个回合在 `carrier=worker` 上执行（该载体没有成员私有 patch，也没有逐成员的 MCP env），其运行时回传该轮身份行里的回合令牌
- **THEN** 归属 SHALL 按令牌命中的回合句柄确定岗位，即使同时有多个舰队的回合在飞；SHALL NOT 以 `attribution_ambiguous` 拒收

#### Scenario: 令牌随身份行下发并说明用法

- **WHEN** 服务端起了一个带回合令牌的舰队回合
- **THEN** 该轮提示里的身份行 SHALL 含 `turn_token=`，且紧随其后说明该值要原样回传给舰队工具的 `turn_token` 参数
- **AND** 不带令牌的回合，提示 SHALL 与改动前逐字相同

#### Scenario: 令牌过期或未知不影响既有判据

- **WHEN** 调用方回传的令牌不存在或已随回合结束失效
- **THEN** 该令牌被忽略，归属按其余优先级继续解析，行为与没有令牌时逐字相同
