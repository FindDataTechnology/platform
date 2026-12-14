---
story: none
story_exempt_reason: "快照谱系判据第二源（F5）——机制面"
---

# Proposal: snapshot-lineage-second-source

## Why（F5）

快照谱系判据只读 platform pod 的 BUILD-INFO.json：pod 起不来（cheap-4 NotReady → platform
全组 Pending，2026-12-12 02:00 实测）→ 判不出 → 快照阻塞。平台故障与快照两个无关系统耦合。

## What Changes

谱系判据加第二/第三来源，按序回落且标注来源：
① platform pod BUILD-INFO.json（现状）
② 快照仓最近快照提交注释里的 base sha（snapshot: paas gitee/main <sha>）
③ ArgoCD Application 的 deployed revision（gh/argocd CLI）

皆读不到才拒（判不出不是通过不变）。

## 判据

- pod 不可达时用 ② 成功判出且 detail 标注 source=snapshot-commit
- 三源皆无时仍拒
