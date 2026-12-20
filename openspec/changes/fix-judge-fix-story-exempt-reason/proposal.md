---
story: none
story_exempt_reason: "纯工具/测试基建：CI 判官自动立案的 story 豁免理由是旧自由文本「CI 判官修复——机制面，skip_specs」，被 story_exemption_invalid 派发闸永拒——fix-ci 自动修复派不出去、CI 红无人认领，属机制面修复"
---

# Proposal: fix-judge-fix-story-exempt-reason — judge-fix 自动立案写合法的 story 豁免前缀，fix-ci 自动修复能被派发

## Why（2026-12-20 04:4x 巡检 #23 实测）

- 判官红自动立案（`scripts/lib/judge-fix.mjs:124` `renderJudgeFixFiles`）给每个
  `fix-ci-<workflow>-<date>` 的 `proposal.md` 写死：
  `story_exempt_reason: "CI 判官修复——机制面，skip_specs"` —— 自由文本，不在约束枚举里。
- 派发面故事豁免闸（`scripts/tide-run-backlog.mjs` `STORY_EXEMPT_REASON_PREFIXES`：`纯工具/测试基建：` /
  `一次性事故修复：` / `规格补记（承载 change：<id>）：`；`storyExemptionDispatchGate`）对
  `story: none` 且理由不在枚举里的新派发直接拒绝，理由码 `story_exemption_invalid`
  （tide-story-exemption-gate 1.2）。
- 于是 2026-12-19 20:40 自动立案的三个 change：`fix-ci-ci-20261219`、`fix-ci-image-20261219`、
  `fix-ci-image-build-check-20261219`（commit 8649d0e85 等）**永远派不出去**，且 drive 每轮还在起：
  - `/tmp/drive-fix-ci-ci-20261219.log` 331 行全是同一句
    `tide-run-backlog: fix-ci-ci-20261219: 拒绝派发 [story_exemption_invalid] … 收到：「CI 判官修复——机制面，skip_specs」`；
  - `/tmp/tide-drive.log` 里 `⚡ launched fix-ci-ci-20261219` **330 次**（330 个不同 pid）、
    `fix-ci-image-20261219` 328 次、`fix-ci-image-build-check-20261219` 326 次；04:45 还在起
    （pid 11382 / 11386 / 11399）——约每 1.5 分钟三件各起一次、秒级被拒退出，已循环 8 小时；
  - 三件在 `task_ledger` 里**无任何行**（从未 admit 成卡），自动修 CI 的回路整条是断的：
    公共仓 unit shard 2/8、3/8、5/8、7/8、8/8 自 12-19 起一直红，无人拥有。
- 同类存量：`openspec/changes/fix-judge-fix-package-test-faces/proposal.md` 也是同源旧文本
  `"CI 判官修复面派生——机制面，skip_specs"`（早于闸上线进的场，暂未被拒）。

## What Changes

- `scripts/lib/judge-fix.mjs` `renderJudgeFixFiles` 的 `proposal.md` 模板：`story_exempt_reason`
  改成合法枚举前缀（`一次性事故修复：CI 判官红自动立案（tide-ci-reader 自动，skip_specs）`）。
- 三个 20261219 自动立案 change 与 `fix-judge-fix-package-test-faces` 的 `proposal.md`：
  `story_exempt_reason` 同步补合法前缀（只改这一行，正文不动）。
- `scripts/lib/judge-fix.test.mjs` 加断言：`renderJudgeFixFiles` 产出的 proposal 里
  `story_exempt_reason` MUST 过 `isLegalStoryExemptReason`（引真函数，不抄正则）。

## Impact

- 只动 judge-fix 模板 + 4 份 proposal.md 的这一行 + 其单测；不改闸、不改前缀表、不改白名单规则。
- 合并后（steward 落 main）：三件 20261219 fix-ci change 过闸 → 自动入台账派发 → 按 tide 流程修 CI 红；
  之后 tide-ci-reader 再自动立案也带合法前缀。