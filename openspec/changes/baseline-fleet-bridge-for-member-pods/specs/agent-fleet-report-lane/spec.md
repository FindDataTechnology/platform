## ADDED Requirements

### Requirement: 成员回合的运行时必须含舰队桥

同一 cell 内承载舰队岗位的成员回合（成员 preset 车道），其 MCP 工具集合 SHALL 含 `fleet`（报数/上报/派发/裁决）与 `fleet-architect`（读编制与回合），**不依赖 pack 或岗位自建时是否声明**。

理由是不对齐本身就是缺陷：平台在每一轮成员 prompt 里注入岗位身份（`fleet=`/`post=`），却让「能对这份身份做事的工具」变成各 pack 的选配项。实测（2026-11-14，用户本人 cell）：37 个已装 pack 中两者都声明的只有 1 个，32 个两者都没有。

- 该基线 SHALL 对同一 cell 的成员 preset 回合成立，不论该 preset 来自 pack、云端目录还是用户自建；非成员回合不受影响。
- 该基线 SHALL 可被收窄且顺序明确：公开面（`publicFacing`）按既有公开面规则裁掉内部编排面（**含 `fleet-architect`**，它虽与 `fleet` 共享前缀但属内部读/编排面）；个人/运维层的显式停用优先于基线。豁免只保留合成里已有的行，SHALL NOT 新增行。
- 基线只加「对自身舰队」的能力：舰队读面在服务端按 cell 归属过滤，SHALL NOT 因暴露该工具而读到别的 cell/主人的舰队。
- 本要求不对 agent-runner pod 车道生效，且 SHALL NOT 被当作该车道已满足：实测（2026-11-14）该车道在本 cell 内没有可达的舰队端点——卫星只监听环回、platform Service 只暴露 3100、网关注册表 20 台数据面里无 fleet 面且 `POST /<name>/mcp` 一律 405。该车道需要先有可达端点（独立变更承担），在此之前「在清单里加一行」不是达成。

#### Scenario: 成员 preset 未声明舰队桥仍可报数与读面

- **WHEN** 一个 pack（或云端目录项、用户自建 preset）的清单未声明 `fleet`/`fleet-architect`，其岗位在成员 preset 回合执行
- **THEN** 该回合 SHALL 能调用 `report_status` 与 `escalate`
- **AND** SHALL 能调用 `fleet_list` / `fleet_spec_read` / `fleet_turns_read` 读到自己的舰队

#### Scenario: 公开面仍然裁掉内部编排面

- **WHEN** 岗位所属 pack 声明 `publicFacing`
- **THEN** `fleet-architect`（内部编排面）SHALL 被裁掉，`fleet` 按既有公开面规则处理
- **AND** 访客可见的回答里 SHALL NOT 出现内部舰队拓扑

#### Scenario: 显式停用优先于基线

- **WHEN** 运维层或个人层显式停用了 `fleet` 或 `fleet-architect`
- **THEN** 该停用 SHALL 生效（基线是默认值，不是不可关闭的强制项）

#### Scenario: 舰队读面不跨 cell

- **WHEN** cell A 的成员回合调用 `fleet_list`
- **THEN** 返回结果 SHALL 只含 cell A 的舰队，SHALL NOT 含其他 cell 或主人的舰队
