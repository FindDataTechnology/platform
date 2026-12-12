---
story: none
story_exempt_reason: "lane 收尾自动 regate 机制（F10）——机制面"
---
# Proposal: tide-auto-regate-on-settle

## Why（2026-12-12 03:35 dls 三岗链实证）

lane 的 agent 交付后（implement 交付 / verifier 证据 notes / reviewer 结论），不会自己跑
`tide-regate --role <role>`，卡级 verdict 永远不落台账，admit 恒拒，三岗链走不到合并——
协调岗被迫手跑 regate，回到「协调岗代验证」的旧病。

## What Changes

runner 在每张卡 settle（gate 判完后）按该卡 claim 的 role 自动跑
`tide-regate <taskId> --role <claimRole>`，让 verdict 无人工步骤落账。

## 判据

- 一条 implement→review→verify 链跑完，admit 直接 exit 0，无人工 regate。
