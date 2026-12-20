# reader-right-tree — spec delta

## ADDED Requirements

### Requirement: 批量重判的判词树必须使交付可达

tide-ci-reader 对 ready 卡的批量重判 SHALL 按交付可达性选树：卡的 lane worktree
可达 → 在 lane 上跑 acceptance；交付 commit 已在主树祖先链 → merged 模式且
mergedSha 取**卡自己的交付提交**；两者皆不可达 → 判 `unknown(judge_tree_unreachable)`
并留事件，MUST NOT 判 block。MUST NOT 用「最后一次碰 change 目录的提交」当作
交付提交（那通常是 plan 提交）。

#### Scenario: 交付在 lane（pool 1.5 复现形态）

- **WHEN** 卡的交付提交在 lane 分支 HEAD 祖先链、主树不含交付文件
- **THEN** acceptance 在 lane worktree 上执行，测试真绿则 pass
- **AND** 旧行为（主树跑测试必然 fail → block/acceptance）MUST NOT 出现

#### Scenario: 交付不可达判 unknown（负例）

- **WHEN** lane 已回收且主树不含卡的交付提交
- **THEN** 判词为 unknown(judge_tree_unreachable) 并留台账事件
- **AND** 不得落 block（判不出不是有罪）

#### Scenario: 真欠账照常红（区分度）

- **WHEN** 交付在 lane 且 lane 上 acceptance 真红
- **THEN** 照常 block 并带失败断言原文
