# sentiment-analysis-evidence Specification

## Purpose
TBD - created by archiving change sentiment-analysis-story-evidence. Update Purpose after archive.

## Requirements

### Requirement: sentiment-analysis 故事的验收以真实锚为证据源

sentiment-analysis 的 4 条 ready 故事 SHALL 以仓内真实文件与命令输出为证据对象；
每条场景判据 MUST 可执行；能力缺失时 MUST 报红。

#### Scenario: 场景判据可执行
- **WHEN** 运行 scripts/test-sentiment-analysis-stories.mjs 的任一声明场景
- **THEN** 退出 0（pass 或具名 fail），无 TODO 桩残留
