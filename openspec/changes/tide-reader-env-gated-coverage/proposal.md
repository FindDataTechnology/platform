---
stories: [us-tide-verify-evidence-not-verdict, us-tide-env-gated-has-exit]
---

## Stories

- us-tide-verify-evidence-not-verdict — 验证岗产证据，verdict 由确定性 gate 给
- us-tide-env-gated-has-exit — 环境门卡有确定的出口——真机轮来临时按登记清单兑现，而不是各自挂空

# Proposal: tide-reader-env-gated-coverage

## Why（2026-12-14 01:15，a2 诊断、我复核）

7 张卡趴 `ready` 超 1 小时，全部 `gate=env_gated_pending`。查它们的尾巴内容：
`acp-harness-execute-rollout` 的 6 条尾巴全是「CI 绿 + 主理人归档」，
`blueprint-authoring-skills` 同理——**等的是 CI 判词，不是真机**。

断点：卡判 `env_gated_pending` 后回 ready；`tide-ci-reader` 的批量重判取数只选
「缺 ci 的 ready 卡」，**env_gated_pending 不在名单内**。于是即使交付 commit 已进
快照、ci 段本可转 pass，也没有任何读者再判它——判词通道对这类卡断供。

（我先试过「launcher 加 env-round 泵」，实测第一张就拒：`ENV_ROUND_NOT_ENV_GATED`
——env-round 是派 worker 去真环境的，对这些卡是烧回合。a2 的修法才是对的：
纯读侧扩张 reader 的取数谓词。）

## What Changes

`scripts/tide-ci-reader.mjs` 的 ready 取数加一条谓词：最新 `task.gate` 为
`env_gated_pending` 的卡也纳入重判（其尾巴若是环境事，regate 会如实保持
`env_gated_pending` 并点名缺哪条——不是无脑转绿）。

## 判据

- 正例：env_gated_pending 且 ci 段现在可推进的卡，一轮 reader 后 verdict 变化。
- 负例：env_gated_pending 且 ci 仍未覆盖的卡，重判后**仍是** env_gated_pending（不洗绿）。
- 既有「缺 ci 的 ready 卡」路径行为不变。
