---
story: none
story_exempt_reason: "跨仓 change 的故事登记断（F18）——机制面"
---
# Proposal: tide-cross-repo-story-links

## Why（F18，b7 扫全蓝图实测）

career-wave1-compat-entry 在 fd-recruitment-mcp 仓，proposal 写了 stories: [us-a-seeker-search, us-a-fetch-truth]；
career.yaml 的这两条 links.changes=[]；check-product-blueprint changes 只扫 paas-tide 自己的 openspec/changes → 跨仓
change 永不被双向校验，tide blueprint board 上 career 故事关联恒空——蓝图实现进度在看板层面不可见。
career 是第一个跨仓领域，这是所有未来领域的通用形态。

## What Changes

方案（提案岗定形）：蓝图 story 增 per-story links.repos（去哪找 change），或校验器支持 --repos；
board 聚合跨仓找 change 台账。判据：career.yaml 填上 links.changes 后 board 显示关联与 gate 状态。
