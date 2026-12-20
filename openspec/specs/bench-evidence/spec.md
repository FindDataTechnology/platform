# bench-evidence Specification

## Purpose
TBD - created by archiving change bench-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: 评测域故事的验收以既有公开面为证据源

bench 蓝图的 2 条 ready 故事 SHALL 以 domains.json 的 bench 条目（status/entry/
demo 出处/evidence 诚实字段）与 market-catalog.json 的 law-bench 在册声明为
验收对象；证据 MUST 是机器可读断言。

#### Scenario: 入口同址成立
- **WHEN** 读取 bench 条目
- **THEN** entry.kind=web、status.kind=available、demo 出处指向 law-bench MCP

#### Scenario: 公开面不可取数如实记录
- **WHEN** 读取 bench 条目的 evidence
- **THEN** evidence.public_ok=false 且 checked_at 非空（不冒充公开可读）
