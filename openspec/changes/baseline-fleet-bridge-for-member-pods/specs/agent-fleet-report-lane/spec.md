## ADDED Requirements

### Requirement: 成员回合的运行时必须含舰队桥

凡承载舰队岗位的运行时，其 MCP 工具集合 SHALL 含 `fleet`（报数/上报/派发/裁决）与 `fleet-architect`（读编制与回合），**不依赖 pack 或岗位自建时是否声明**。

理由是不对齐本身就是缺陷：平台在每一轮成员 prompt 里注入岗位身份（`fleet=`/`post=`），却让「能对这份身份做事的工具」变成各 pack 的选配项。实测（2026-11-14，用户本人 cell）：37 个已装 pack 中两者都声明的只有 1 个，32 个两者都没有；worker 车道的 MCP 集合是成员 descriptor 的并集、没有基线，抽到的真实 worker home 里只有一个 memory 挂载。

- 该基线 SHALL 按 carrier 一并成立：`worker`（成员 pod）与 `cell`（成员 preset）两条车道结论一致；SHALL NOT 只在其中一条成立。
- 该基线 SHALL 可被收窄且顺序明确：公开面（`publicFacing`）按既有公开面规则裁掉内部编排面；个人/运维层的显式停用优先于基线；非成员回合不受影响。
- 基线只加「对自身舰队」的能力：舰队读面在服务端按 cell 归属过滤，SHALL NOT 因暴露该工具而读到别的 cell/主人的舰队。

#### Scenario: worker 上未声明舰队桥的 pack 岗位

- **WHEN** 一个 pack 的清单未声明 `fleet`/`fleet-architect`，其岗位在 `carrier=worker` 上执行回合
- **THEN** 该回合 SHALL 能调用 `report_status` 与 `escalate`
- **AND** SHALL 能调用 `fleet_list` / `fleet_spec_read` / `fleet_turns_read` 读到自己的舰队

#### Scenario: cell 与 worker 结论一致

- **WHEN** 同一个岗位分别在 `carrier=cell` 与 `carrier=worker` 上执行回合
- **THEN** 两条车道的可用舰队工具集合 SHALL 一致（顺序无关）

#### Scenario: 公开面仍然裁掉内部编排面

- **WHEN** 岗位所属 pack 声明 `publicFacing`
- **THEN** `fleet-architect`（内部编排面）SHALL 被裁掉，`fleet` 按既有公开面规则处理
- **AND** 访客可见的回答里 SHALL NOT 出现内部舰队拓扑

#### Scenario: 显式停用优先于基线

- **WHEN** 运维层或个人层显式停用了 `fleet` 或 `fleet-architect`
- **THEN** 该停用 SHALL 生效（基线是默认值，不是不可关闭的强制项）
