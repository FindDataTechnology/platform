# Tasks

> 生成投影：本文件从 `tasks.yaml` 与台账状态回填，不手改。派发以 `tasks.yaml` 为唯一输入。

## 1. 实施

- [x] 1.1 `tide admit` 子命令（读台账 → mergeGateFor → 输出 verdict/missing；--json；事件留痕）<br>验证：`node --test test/tide-admit.test.mjs` → 9/9 绿（exit 0，2026-12-11）
- [x] 1.2 `tide-merge` 技能补「合并前先跑 tide admit」段（0 节：exit 0 才可合 / exit 1 停下补证据、不许口头放行 / exit 2；`task.merge_admission` 留痕一句）+ manifest 描述同步<br>验证：`node --test scripts/tide.test.mjs` → 23/23 绿（exit 0，2026-12-11）。**须用 `/opt/homebrew/bin/node`**：沙箱自带 node v20 载 `better-sqlite3` 段错误（exit 139），非本 diff 所致。红绿对照：正文塞 `env_gated_pending` → 该测试红并点名文件与术语；正文加到 61 行 → 红「超过 60 行上限」；还原后 23/23 绿
  - 版本 bump 未做，事实：`scripts/tide.test.mjs:442` 钉 `version === "1.5.0"`，且 `:445-447` 要求五个 SKILL.md frontmatter 版本同数；本卡白名单只有 `tide-merge/SKILL.md` + `manifest.json`，动版本必红。已按 gate 为准保留 1.5.0，bump 需另开卡同时改测试与五份 frontmatter。

## 2. 审核

- [x] 2.1 审核岗按 change 的 Scenarios 对拍 1.1/1.2 的 diff，verdict 进台账<br>验证：recordReview（wave backlog-1796975685936-fjul6l, task bl-expose-tide-merge-admission--2.1, verdict=pass, 理由含文件:行号指针）

## 3. 验证

- [x] 3.1 验证岗对 pass 的审核产出真实证据（命令行复跑 + 退出码）<br>验证：recordReview（task bl-expose-tide-merge-admission--3.1, verdict=pass；复跑 node --test test/tide-admit.test.mjs → 9/9 exit 0）
