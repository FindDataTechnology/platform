---
stories: [us-tide-flow-weight-tiers]
---

## Stories

- us-tide-flow-weight-tiers

# Proposal: tide-flow-weight-tiers

## Why（用户 2026-12-15 判断）

用户原话：「现在是所有的 change 都必须走完整的流程吗？我觉得有些调整其实走简易机制
就可以的，全部走完整流程其实不合适，其实 openspec 也有类似的机制，explore 的时候，
如果很简单的需求，直接就做了，都不用立 change，你觉得这样是否合适？」

现状：每个 change 固定四卡（implement→review→verify→merge）+ 四轮 lane 派发 +
快照等待 + archive，小到改一个 YAML 引号、大到调度架构重写成本相同。当日实证：
- 直接提交的 3 个小修复（判据锚点 d865e56b7、YAML 引号 744195967、卡级 harness
  声明 bc78dcd7f）都做对了——若走全流程，每个 2-4 小时；
- 反面：facet-core.yaml 手改插错位置（无任何闸）把一个文件写坏——轻路径也需要
  最小验证，问题不在「有没有流程」，在「流程重量不分档」。

## What Changes

1. proposal 头部增 `tier: quick | full`（缺省 full，字节等价现状）。
2. `quick` 的准入判据（机器校验，fail loud）：
   - 白名单 ≤3 文件；
   - 不触碰模式面：`scripts/tide-*.mjs` 调度面、判据/闸自身（gate 探针、
     lib/flow-policy、check-product-blueprint 等）、约束文件；
   - 不新增/删除公开导出接口。
   违规拒绝派发并具名报错（quick_scope_exceeded / quick_pattern_change）。
3. quick 卡派发：只注册一张 implement 卡，gate 四检（ci/acceptance/
   file-whitelist/openspec）通过即 settle，无 review/verify/merge 三段；
   台账事件面与全流程卡同构（created/claimed/gate/settled 一个不少）。
4. merge 占位卡对 quick change 不生成；archive 判定接受「单 implement 卡 done」为
   完成态（与 steward-three-rows 并存：全流程 change 仍要三行齐备）。

## 判据

见蓝图 us-tide-flow-weight-tiers A1/A2/A3。

## Out of Scope

- 不改全流程 change 的任何行为（缺省 tier=full 字节等价）；
- 不引入「不立 change 直接做」的无记录路径——quick 仍是 change + 台账，只是更薄
  （审计不丢是今晚黑洞类教训的直接要求）；
- 不在本 change 做 tier 的自动推断（先手动声明，后续 replay 数据够了再说）。
