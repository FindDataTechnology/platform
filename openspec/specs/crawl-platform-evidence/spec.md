# crawl-platform-evidence Specification

## Purpose
TBD - created by archiving change crawl-platform-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: 抓取平台故事证据必须锚真实校验器/渲染器

us-cp-manifest-goes-live 与 us-cp-streams-not-buffers 的证据 SHALL 来自跨仓
fd-industry-data 的 validate_manifests / reconcile_render 契约面与既有测试；
跨仓不可达时 MUST 返回 unknown，MUST NOT 凭空 pass。

#### Scenario: 非法 manifest 被拒
- **WHEN** manifest 声明 enabled=false 却带 schedule（或类型错误）
- **THEN** validate_manifests 拒绝并给具名错误

#### Scenario: 渲染器契约在
- **WHEN** reconcile_render.py --help 运行
- **THEN** 输出含 --content-dir/--json（可机器消费的渲染面）
