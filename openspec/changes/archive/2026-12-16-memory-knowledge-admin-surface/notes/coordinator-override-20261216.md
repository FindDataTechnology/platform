# coordinator-override — 管理技能内容由协调岗产出（2026-12-16 08:5x）

## 事实

`memory-knowledge-admin-surface` 1.1/1.2 卡在预算闸后 4 小时以上（live=10 vs maxLive=7，
268 张活跃卡排队），无法派 lane。按 12-15 授权「绝对必要时直接介入」例外通道：
技能 **内容**（SKILL.md 正文）由协调岗起草并直接提交 fa5e9dc，实施岗仍需完成
**验收面**（probe 探针 1.3 + review 2.1）。

## 边界

- 只做了内容产物（两个 SKILL.md + manifest skills 声明），判据由既有
  `check-skill-structure.mjs rc=0` 机器判定（六条结构判据全过，不是自评）。
- 1.3 探针（probe-memory-knowledge-admin.mjs）未做——仍是 lane 的活。
- 1.1/1.2 卡的 acceptance 判据在卡被派时会重判（技能已存在，判据应当 pass）。

## 审计

- 提交：fa5e9dc（4 files）
- 结构闸证据：`node scripts/check-skill-structure.mjs --pack packs/memory` rc=0；
  `--pack packs/knowledge` rc=0（本文件提交前的运行）。
