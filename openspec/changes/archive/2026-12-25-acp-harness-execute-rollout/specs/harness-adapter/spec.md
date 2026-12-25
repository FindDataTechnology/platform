# Delta: harness-adapter

## ADDED Requirements

### Requirement: ACP 执行面托管 = catalog 记录、allowlist 映射与物化三件套齐备

一条 harness 出现在 runner 的 heartbeat 托管集合中 SHALL 以「三件套齐备」为准：catalog 有成套 `execute` 段（adapter=acp + layout + names）、runner 侧 allowlist（`AGENT_RUNNER_ACP_COMMANDS`）有该 name 的启动命令映射、物化层有该 harness 的 layout 落位实现。三者由同一条 catalog 记录驱动——layout 落位优先消费 catalog `install` 面已声明的落位字段（instructions/commands 的落位文件与目录），layout 实现内 SHALL NOT 为单个 harness 硬编码第二条落位表；缺任一件的 harness MUST NOT 进托管集合，且部署与岗位轮对它的拒绝沿用 `harness_not_hosted_here` 结构化失败，MUST NOT 以「adapter 名字存在」或「命令已在 allowlist」单独为据放行。

#### Scenario: 三件套齐备才进 heartbeat

- **WHEN** 一条 harness 的 catalog execute 段、allowlist 映射、layout 落位三者齐备且 rig 真跑通过
- **THEN** runner 的 heartbeat 托管集合含该 harness，部署与岗位轮可声明使用它

#### Scenario: allowlist 有命令但 catalog 无 execute 段不放行

- **WHEN** `AGENT_RUNNER_ACP_COMMANDS` 含某 harness 的映射而该 harness 的 catalog 记录无成套 execute 段
- **THEN** 该 harness 不进托管集合，声明它的部署被结构化拒绝

#### Scenario: layout 落位由 catalog install 声明驱动

- **WHEN** 一个 ACP harness 的 layout 物化执行
- **THEN** persona 与各模块落位文件/目录取自该 harness catalog `install` 面的落位声明，物化层无该 harness 专属的硬编码落位表
