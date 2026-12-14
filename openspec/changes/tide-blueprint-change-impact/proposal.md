---
story: none
story_exempt_reason: "tide 机制 change（蓝图变更消化机制）——机制面，服务的是所有故事的演进纪律"
---
# 待提案岗填充（骨架已建，取证见派发 note）

## Why（用户 2026-12-12 点题 + b7 取证四条）

career.yaml v1→v4 全部重写，但 tide 没有「蓝图变更 → 既有产品/change 如何调整」的机制：
1. 版本校验只防手误不防语义漂移（v1→v4 19 条故事 id/语义全改，校验器全绿）；
2. story 删/改名后挂它的 change 只有 RELATION_STORY_UNKNOWN 报红，没有复审/降级/归档路；
3. 没有影响面读面（tide blueprint 只有 list/show/board/audit）；
4. 没有「规划岗」承接蓝图变更消化。

## What Changes（提案岗细化）

①`tide blueprint impact <story|blueprint>` 影响面命令；②story 删除/改名处置流程（change 显式复审：
重挂/豁免/归档，不能只报红）；③「规划岗」角色定义（输出调整计划、立新 change、标记淘汰产物）。

## 真实案例

career 4 版蓝图 3 版废（v1-v3 只在 history 作废声明里）。
