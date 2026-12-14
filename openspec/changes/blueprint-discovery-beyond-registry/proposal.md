---
stories: [us-tide-blueprint-drives-itself, us-stories-climb-to-verified]
---

## Stories

- us-tide-blueprint-drives-itself
- us-stories-climb-to-verified

# Proposal: blueprint-discovery-beyond-registry

## Why（用户 2026-12-14 深夜点破）

「蓝图的发现和迭代机制也有问题，不然为什么会缺失这么多领域和领域故事呢」。

实测证据：蓝图缺口的唯一判据是 `blueprint-gap-scan`，它的域清单只来自
`web/public/domains.json`（16 条注册记录）。但仓里还有第二张能力图
`site-plaza/capability-domains.json`（12 条：data-intelligence / crawl-platform /
legal-text / document-processing / video-generation / coding-workspace /
zhiyu-communication / yongyi-memory / service-desk / wanxing-runtime /
yizuo-cluster / artifact-studio），与 domains.json **零交集**——这 12 个产品面
既没蓝图也永远不报缺口（gap=0 是假绿）。同一根因的另一个面：现有 16 个域平均
7.3 条故事，而 career 有 23 条——故事深度没有任何机制在要求。

**根因**：发现机制以「有人先把域注册进 domains.json」为前提。注册是手工动作，
没注册 = 看不见 = 永远不报缺口。这与「有闸无读者」同族：闸只读一个手工维护的清单。

## What Changes

1. gap-scan 的域清单改为**多源并集**：domains.json ∪ capability-domains.json ∪
   已存在蓝图文件名 ∪ 各产品仓的 README/入口线索（后两者为「未注册但存在」）。
   未注册但存在的面输出为 `unregisteredSurfaces`（metric，不是 gate——注册动作仍
   归人/提案岗）。
2. drive 的 blueprint-gaps 日志行改名分层：`gaps`（注册域无蓝图）+
   `unregisteredSurfaces`（产品面未注册）+ `stories-without-carrier`。
3. 故事者深度：每域故事数低于阈值的，proposer 泵按「深度缺口」产提案（阈值与
   分批策略归 2.1 卡，先出量化报告）。

## Out of scope

- 不自动写 domains.json（注册是人的裁决）。
- 不在本 change 内补故事内容——本 change 只修「看不见」的机制。
