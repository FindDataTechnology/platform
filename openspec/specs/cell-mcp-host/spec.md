# cell-mcp-host Specification

## Purpose
把「只读 cell env」的那几个 MCP 卫星进程从一个 dsh runtime 一份，改成**一个 cell 一份宿主、
各 dsh 世代按 url 接入**，从而在每个 cell 有多个 runtime（主对话 bridge 与 worker 槽）时
省掉重复的卫星常驻内存。它同时规定边界：宿主失败不跨 cell、不改回合语义；成员级覆盖
（library/actions 等按人、按会话的开关）不经宿主下发；共享是否生效必须可观测。

## Requirements

### Requirement: 每 cell 一份 MCP 卫星宿主

同一 cell 的多份 dsh runtime（主对话 bridge 与各 worker 槽）SHALL 共用该 cell 的一份 MCP 卫星
宿主，而不是各自拉起一套卫星子进程。宿主 SHALL 以该 cell 的身份与凭据运行，SHALL NOT 接受
调用方声明的 cell 标识（同一 cell 内所有调用方本就同属该 cell，宿主无需也不得区分租户）。

#### Scenario: 一个 cell 开两个 worker 也只有一套卫星

- **WHEN** 一个 cell 同时运行主 bridge 与一个或多个 worker 槽
- **THEN** pod 内属于该 cell 的 MCP 卫星进程只存在一套
- **AND** 每个 dsh 世代都能正常列出并使用同一套工具

#### Scenario: 不开 worker 时形态不变

- **WHEN** 部署为 `TASK_WORKER_MAX=0`（单 dsh）
- **THEN** MCP 组合结果与变更前逐字节相同（stdio 条目、env 注入方式都不变）

### Requirement: 宿主失败不跨 cell、不改回合语义

宿主不可用时，该 cell 的 MCP 工具 SHALL 按 dsh 既有连接失败语义降级（记录原因、工具不可用），
SHALL NOT 影响其它 cell，SHALL NOT 中断该 cell 已在进行或后续的对话回合；宿主恢复后 SHALL
自动可用，无需重启该 cell。

#### Scenario: 宿主挂掉只影响本 cell 的工具面

- **WHEN** 某 cell 的卫星宿主崩溃
- **THEN** 该 cell 的 MCP 工具变灰并记录原因
- **AND** 其它 cell 的工具面不受影响，该 cell 的对话回合仍可进行

#### Scenario: 宿主恢复后自动可用

- **WHEN** 宿主重新起来
- **THEN** 该 cell 无需重启即可再次使用 MCP 工具

### Requirement: 成员级覆盖不从宿主下发

fd-memory 的成员令牌与 library 的成员集合 SHALL 继续按 worker 私有配置下发，SHALL NOT
因为宿主共享而放宽为「该 cell 的账号级视图」。

#### Scenario: 成员的记忆与书库范围不变

- **WHEN** 一个 worker 以某成员身份运行
- **THEN** 它能看到的记忆令牌与书库集合与该成员一致
- **AND** 不会因为共享宿主而看到该 cell 账号下的全部记忆或全部书库

### Requirement: 共享效果可观测

内存面 SHALL 能看出每个 cell 的 MCP 卫星进程数量，使「共享是否生效」不必靠 ps 手工核对。

#### Scenario: 面上一眼看出卫星数量

- **WHEN** 运维读取内存面
- **THEN** 每个 cell 行可读出其卫星进程数与总量
- **AND** 单 dsh 的 cell 与多 worker 的 cell 可直接对比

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

<!-- 2026-12-03 验证状态（不是需求，是读数）：
  修复分三笔：06a712727（deferred 档 + 抖动）→ d3767d51e（deferred 档须把被站点钉死的
  ready 预算「抬高」而不是跳过）→ 085bc2c56（writeMemberMcpPatch 每回合重写会覆盖回 4000）。
  线上 sha-5896d6f 只含第一笔：实测 /api/debug/tool-registry 为 total=221 servers=21，
  fd-open-data-mcp 仍缺席；该 cell 的 mcp.patch.yml 里 21 条仍是 4000ms、仅 6 条 15000ms。
  即「部署镜像落后修复两笔」，不是预算/并发残余。含三笔的镜像 sha-b4414ed 已铸于 hkccr
  （amd64 sha256:2834588…），尚未 relay 到 ccr，故未上产、未验证。在此之前的 19/20 读数
  同样作废，须以含 085bc2c56 的镜像重新验收。 -->
### Requirement: Every MCP server has a startup budget

每个 `dsh-mcp-client` entry SHALL 携带 `startupTimeoutMs`（默认 3000ms，env `MCP_STARTUP_TIMEOUT_MS` 可调），约束该 server 的 resolve/connect/tools-list。超过预算的 server SHALL 不阻塞 cell 启动，按既有 reconnect 语义后台补挂或保持不可用，并在诊断中如实标注为启动超时。

#### Scenario: 死 server 不再拖垮唤醒
- **WHEN** 某个远端 MCP server 在此预算内无法完成握手
- **THEN** 该 server 被标记启动超时，cell 其余部分照常就绪，唤醒总时长不随该 server 的挂起而无限增长

#### Scenario: 健康 server 不受影响
- **WHEN** 某 server 在预算内正常连接
- **THEN** 其工具照常可用，行为与未设预算时一致

### Requirement: Startup timeout is truthful in diagnostics

因预算超时被放弃的 server MUST 在状态/日志中可辨识（计数与逐条原因），不得表现为「从未存在」。

#### Scenario: 超时可见
- **WHEN** 本轮唤醒有 N 个 server 超时
- **THEN** 唤醒记录 `mcp_timeout_count=N`，且每个超时 server 有一条带原因的诊断

#### Scenario: 未设预算时保持旧形状
- **WHEN** `MCP_STARTUP_TIMEOUT_MS` 明确关闭（或不写该字段）
- **THEN** 生成的 entry 与现状 byte-identical，回滚面成立
