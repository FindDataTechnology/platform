# Spec Delta — facet-fleet-plane

## ADDED Requirements

### Requirement: 组织面的删除必须到达运行面且失败不分叉

谦面对一个 linked 舰队（有来源 pack、在运行域有实体）的删除 SHALL 先让运行域删除该舰队
（停其物化作业、归档、回收），运行域**明确确认**（`ok`）后再删谦面本地行。MUST NOT 只删
本地而运行域继续跑回合、继续计费。

运行域未确认删除时（`no_run_domain_fleet` / `unconfigured` / `resolution_unavailable` /
`unreachable` / `error`），删除 SHALL 失败（409 `run_domain_unavailable`）且 MUST NOT 删除
本地行。仅 `ok` 放行本地删除。

删除传播 SHALL 依赖能真实解析「该 linked 舰队在运行域 id」的端点；当解析端点本身缺失或
不可用（404 且无 `no_run_domain_fleet` 码）时，MUST NOT 把「解析不可用」误判为「运行域无
实体」而放行本地删除。

手工舰队（无来源 pack）的删除 SHALL 维持纯本地行为，MUST NOT 因本要求去联系运行域。

#### Scenario: 删除传播

- **WHEN** 主人在谦面删除一个 linked 舰队，运行域确认删除成功
- **THEN** 运行域对应舰队被删除（作业移除、归档、回收），且谦面本地行随删除
- **AND** 它不再跑回合、不再计费

#### Scenario: 运行域未确认则不删本地

- **WHEN** 运行域删除失败或无法确认（`error`/`unreachable`/`unconfigured`/`no_run_domain_fleet`）
- **THEN** 谦面返回 409 `run_domain_unavailable`，本地行仍在，两端不分叉

#### Scenario: 解析不可用不放行

- **WHEN** 解析端点缺失（404 且无 `no_run_domain_fleet` 码）
- **THEN** 删除被判为「无法判定」并拒绝，本地行仍在（MUST NOT 当作「无实体」放行）

#### Scenario: 手工舰队本地删

- **WHEN** 删除一个无来源 pack 的手工舰队
- **THEN** 只在本地删除，不调用运行域
