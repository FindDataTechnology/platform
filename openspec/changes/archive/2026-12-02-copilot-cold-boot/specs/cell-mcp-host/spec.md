## ADDED Requirements

### Requirement: 每个 MCP server 的启动必须有预算

一个 MCP server 的激活（连接 + 首次工具同步）SHALL 在有限预算内完成或放弃（默认 3 秒，部署可配）。超时的 server MUST NOT 阻塞 cell 的「可对话」就绪，MUST NOT 中断其它 server；系统 SHALL 在诊断中如实标注该 server 为超时/未就绪，并 SHALL 按既有重连语义在其后恢复。

#### Scenario: 一个不可达的 server 不拖垮启动
- **WHEN** 某个远端 MCP server 在唤醒时不可达
- **THEN** 该 server 在预算到期后被判未就绪，其余 server 与 cell 就绪不受影响，诊断里能看到“超时”而不是整体失败

#### Scenario: 晚到的 server 自动可用
- **WHEN** 一个启动期超时的 server 随后恢复可达
- **THEN** 其工具按既有重连/工具同步语义出现，无需重启 cell

### Requirement: 启动分级（核心先、可选后）

当部署启用分级启动时，cell SHALL 先完成「核心 server 集」的激活即进入可对话就绪，其余 server SHALL 在就绪后继续补挂；就绪判定 MUST NOT 等待可选 server。补挂期间工具面 SHALL 如实反映当前可用集合（不冒充全量），补挂完成 SHALL 可被观测。

#### Scenario: 就绪不等可选工具
- **WHEN** 分级启动开启且可选 server 仍未连上
- **THEN** cell 已经可以接受并回答提示，工具面只列可用工具

#### Scenario: 补挂完成可观测
- **WHEN** 全部声明 server 完成激活
- **THEN** 观测面记录“补挂完成”及耗时，不再有未就绪标记

### Requirement: 每次唤醒只写最终形态的 MCP patch 一次

一次唤醒中，MCP patch（及其卫星 host 列表）SHALL 以最终运行形态写入一次；MUST NOT 先写一版不含卫星 host 地址、随后再重写。内容未变化时 SHALL 跳过写入。

#### Scenario: 单次唤醒无重写
- **WHEN** 一个 cell 被唤醒并完成启动
- **THEN** 该次唤醒中 mcp.patch 只出现一次 `wrote`（或一次 `reused`），不出现同内容的第二次写

#### Scenario: 内容变化必写
- **WHEN** server 集合、凭据或卫星 host 地址发生变化
- **THEN** patch 被重写，旧内容不残留
