# rework 集中派发预警（finddata-39 提示 + 我方实算，2026-12-14 05:35）

1.2 的 inspect heal 落地后，11 张分卡一次性进 blocked，launcher 的 rework 轮
（--limit 2，每 ~3min 一拍）会连续捡走。评估：
- 11 张 / 每拍 2 张 / 每 3min → 约 9 拍 = 27min 消化完，可接受；
- 但若与 guard 停掉的翻台腾出的 pool 槽叠加，可临时把 launcher rework limit
  提到 4（一行环境变量，不改代码）。届时看 `tide drive --rework --dry-run` 的
  free 与 queue 深度再定。

分卡名单（heal 转换对象，05:35 实算）：
bl-add-tide-norm-injection--1.2, bl-platform-data-migration-cheap5--1.1,
bl-platform-data-migration-cheap5--2.1, bl-add-wave-close-liveness--review,
bl-add-collector-repo-gates--1.1, bl-add-collector-repo-gates--2.1,
bl-tide-portable-onboarding--5.1, bl-tide-board-per-operator--1.1,
bl-add-domain-blueprints-lex--review-verify, bl-add-progress-digest--1.2,
bl-tide-ci-ancestry-resolve--1.1

（另 3 legacy 归 supersede、3 merge 归 steward 面。）
