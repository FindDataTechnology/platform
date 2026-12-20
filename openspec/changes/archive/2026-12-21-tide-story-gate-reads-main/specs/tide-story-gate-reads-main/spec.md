# tide-story-gate-reads-main delta

## ADDED Requirements

### Requirement: 故事豁免派发闸以主仓 proposal 为准

`tide-run-backlog` 的 `storyGateRefusalsOf` 判定一个 change 的 `story: none` 豁免是否合法时，
SHALL 以主仓（canonical：执行脚本所在仓库根，即传入的 `fallbackRoot`）的
`openspec/changes/<change>/proposal.md` 为准：主仓存在该文件时 MUST 只用主仓文本，
MUST NOT 被 `repoRoot`（stale worktree）的旧副本覆盖，也不得用 worktree 副本「洗白」；
仅当主仓无该 change 的 proposal.md 时，才退回 `repoRoot` 的副本判定。
`TIDE_STORY_GATE=0` 的字节等价回滚与三类合法前缀枚举保持不变。

#### Scenario: 主仓已修好、worktree 仍是旧文本 → 放行

- **WHEN** 主仓 `proposal.md` 的 `story_exempt_reason` 以「纯工具/测试基建：」开头，而 `repoRoot`
  （落后数百提交的 worktree）同路径副本仍是旧文本「基础设施迁移：…」（无合法前缀）
- **THEN** `storyGateRefusalsOf({ repoRoot: worktree, fallbackRoot: main })` 返回 `[]`，该 change
  可正常派发（不再循环拒 `story_exemption_invalid`）

#### Scenario: 主仓非法 → 仍拒（不得被 worktree 副本洗白）

- **WHEN** 主仓 `proposal.md` 的 `story_exempt_reason` 没有合法前缀，而 worktree 副本带合法前缀
- **THEN** 仍拒，理由码 `story_exemption_invalid`

#### Scenario: 主仓没有该 change → 退回 worktree 副本判定

- **WHEN** 主仓 `openspec/changes/<change>/proposal.md` 不存在
- **THEN** 读 `repoRoot` 的副本按同一枚举判定：合法放行；非法拒 `story_exemption_invalid`