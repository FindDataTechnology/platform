# fix-judge-fix-story-exempt-reason delta

## ADDED Requirements

### Requirement: 判官自动立案生成的 story 豁免理由必须过派发面豁免闸

`scripts/lib/judge-fix.mjs` 的 `renderJudgeFixFiles` 产出的 `proposal.md` 中 `story_exempt_reason`
MUST 以合法枚举前缀开头（`纯工具/测试基建：` / `一次性事故修复：` / `规格补记（承载 change：<id>）：`），
MUST 使 `isLegalStoryExemptReason`（`scripts/tide-run-backlog.mjs`）返回 true；MUST NOT 再写自由文本
「CI 判官修复——机制面，skip_specs」。

#### Scenario: render 出的 proposal 过 storyExemptionDispatchGate

- **WHEN** `renderJudgeFixFiles(plan, ...)` 生成 `proposal.md` 文本并喂给
  `storyExemptionDispatchGate({ proposalText, env: {} })`
- **THEN** 返回 `ok:true, refused:false`（改前旧文本返回 `refused:true, code:"story_exemption_invalid"`）

#### Scenario: 单测钉住理由合法

- **WHEN** `node --test scripts/lib/judge-fix.test.mjs`
- **THEN** 全绿，且其中一条断言对 render 出的 `story_exempt_reason` 调 `isLegalStoryExemptReason` 为 true

### Requirement: 现存三个 20261219 fix-ci change 与判官派生 change 的豁免理由同步改为合法

`fix-ci-ci-20261219`、`fix-ci-image-20261219`、`fix-ci-image-build-check-20261219`、
`fix-judge-fix-package-test-faces` 四份 `proposal.md` 的 `story_exempt_reason` MUST 补合法前缀
（只改这一行，正文不动），使三件自动立案 change 能通过派发闸进入台账。

#### Scenario: 文件里不再有自由文本「机制面」

- **WHEN** `grep -n 机制面 openspec/changes/fix-ci-ci-20261219/proposal.md`（其余三份同）
- **THEN** 无命中（exit 1）

#### Scenario: 合并后 fix-ci 自动修 CI 回路不再被拒（观测判据）

- **WHEN** 合并后下一轮 drive 再 launch `fix-ci-ci-20261219`
- **THEN** `/tmp/drive-fix-ci-ci-20261219.log` 不再新增 `story_exemption_invalid` 行，且
  `task_ledger` 出现 `fix-ci-ci-20261219` 的 task 行