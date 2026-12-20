# yongyi-evidence Specification

## Purpose
TBD - created by archiving change yongyi-memory-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: 永忆故事证据必须来自真服务调用或诚实 unknown

us-ym-cross-session / us-ym-handoff 的证据 SHALL 来自 fd-memory MCP 的真实调用
或其在册声明面；无凭据时探针 MUST 返回 unknown（退出 2），MUST NOT 伪造 pass。

#### Scenario: 鉴权门真实存在
- **WHEN** 匿名 POST /mcp
- **THEN** 返回 401/403

#### Scenario: 交接工具在册
- **WHEN** 读取 fd-memory 的工具面声明
- **THEN** memory_handoff_begin / memory_handoff_list 可见
