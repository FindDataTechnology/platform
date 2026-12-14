---
story: none
story_exempt_reason: "openspec change 元数据模板（F7）——机制面"
---

# Proposal: openspec-change-metadata

## Why（F7）

新建 change 的 .openspec.yaml 只写 `skip_specs: true` → validate 不认（需 schema + created
元数据），gate 的 openspec 检查判红。今晚两条新 change（pack-dashboard-lint-fix、
fix-tz-read-projection）都踩了，手补元数据两次。

## What Changes

openspec-propose skill / change 模板给全字段；或 openspec CLI 创建时自动补 schema/created。
gate 的 openspec 检查对该错误给出「缺元数据」的具体提示而不是泛红。

## 判据

- 新建 change（按 skill 流程）默认 .openspec.yaml 通过 validate --strict
