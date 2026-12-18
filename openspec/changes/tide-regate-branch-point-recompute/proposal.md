---
story: none
story_exempt_reason: "纯工具/测试基建：机制面：tide 判词链的 branch-point 证明在真实 lane 形状上恒拒（用户 goal：反过来优化 tide）"
---

# Proposal: tide-regate-branch-point-recompute

## Why（2026-12-17 12:2x 实测，29 张卡被卡）

reader 每轮批量重判 40 张，稳定出现 `ci: unknown — pushed base X cannot stand for
judged Y: ... (parallel rewrite)`。实测三对：

| 卡 | 记录 baseSha | 交付 sha | 真 merge-base(delivery, main) |
|---|---|---|---|
| bl-platform-idp-degraded-boot--1.1 | 6c6813b05 | 544c121e4 | **5e6060b7e** |
| bl-tide-dispatch-resilience--1.1 | c79556111 | 3c9458b45 | — (同形态) |
| bl-knowledge-public-artifact-face--1.1 | a7fe1a558 | 5f5c81603 | — (同形态) |

三对全部满足：交付提交可达、真正分支点是交付的祖先，但**记录的 baseSha 不是**
——它是 lane 切树之后 main 又前进到的提交（refreshCardSnapshot/重 offer 时刷新）。
`branchPointProof` 判 `base ≤ judged` 因此恒 false → `unrelated (parallel rewrite)`
→ ci 永远 unknown → admit 永远缺 ci。**29 张 ready 卡卡在这里**。

## What Changes

1. `scripts/tide-regate.mjs`：当记录的 baseSha 不是 delivery 的祖先时，
   用 `git merge-base <delivery> gitee/main` 重算真分支点（若重算值确实是交付
   祖先且可达），以它作 fallbackSha 继续判；事件 detail 标 `baseRecomputed:true`
   并记录原值——不静默改写审计字段。
2. 重算也失败（对象缺失）→ 维持既有 `unrelated/unproven` 拒绝（不放松）。
3. 回归：真实三对形状（记录 base 在交付之后）+ 负例（真无共同祖先的孤提交）。

## 判据（能在真实数据上变红）

- 用上面三对真 sha 注测：重算后 relation=branch_point 且事件 detail 带两个 base；
- 负例：构造无 merge-base 的提交 → 仍拒。
