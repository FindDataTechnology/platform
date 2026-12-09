# 2026-12-09 真机验收（4.1 / 4.2）

`scripts/verify-tide-convergence.mjs` 用真 ACP（claude-agent-acp）跑两个 dispatchTask：
- **4.1 开场白回合**（只回一句、不落 whitelist 文件）→ `not_converged` / `opening_only_no_deliverable`，status=ready（NOT done）。「开场白读成完成」的 bug 已关。
- **4.2 真落盘回合**（建 done-marker.txt 内容 CONVERGED）→ `converged` / `deliverable_observed`，`landed:true`。

原始报告：
```json
{
  "openingOnly": { "ok": false, "status": "ready", "reason": "incomplete",
                   "verdict": "not_converged", "convergenceReason": "opening_only_no_deliverable" },
  "fileLanding": { "ok": true, "status": "blocked", "verdict": "converged",
                   "convergenceReason": "deliverable_observed", "landed": true }
}
```
（fileLanding 的 status=blocked 是因为 whitelist 派生/close-loop 之外的 gate 项 unknown，非收敛判据——收敛本身是 converged。判据链正确：convergence=converged 是"真交付"，gate 其余项另行判。）
