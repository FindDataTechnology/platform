---
story: none
story_exempt_reason: "已归档机制 change——机制面，不承诺用户可见行为"
---

# 提案：tide-runtime-truth —— 运行代码来源可证 + 无 remote 仓的 CI 判 not_applicable

## Why

2026-12-12 b7 的两条实证暴露「运行中的代码不可证」这一族缺陷：

1. **G12**：`tide` 全局 shim 跑的是已安装 bundle（无 scripts/ 目录、三个驱动脚本 esbuild 内联），今晚对源码树的 G7/G11 修复**在 lane 里从未生效**——三次 `acceptance fail` 后才被识破。`runTideScript` 优先 in-process 是设计（全局安装无 scripts 目录也能跑），但没有任何观测面区分「跑的是哪棵树」。
2. **G8 子项**：无 GitHub remote 的本地仓（如 jobseeker-presets）首次进 tide，`ci` 检查恒 unknown——表现上卡位永远不能 done，但语义上应是「本仓不适用 CI」而非「判不出」。

## What Changes

- **codeOrigin 进 gate 证据**：`task.gate` 事件的 detail 增 `codeOrigin: "source"|"bundle"`（来源同 `TIDE_CODE_ORIGIN`/模块 URL 判定）。历史审计可区分「这次 gate 是哪棵树判的」。
- **CI 探针的 not_applicable 态**：`server/tide-gate-probes.js` 的 ci probe 在「无 remote + 无 TIDE_CI_VERDICT_FILE」时返回 `status: "not_applicable"`（带理由），tide-gate 把它算作**可合意的通过**（同 pass 类，但读面显示 not_applicable 与 unknown 区分）。
- **tide status/dispatch 的 origin 行**：已有（4d63b55 + 0be1768），本 change 只补 gate detail。

## Impact

- `server/tide-gate-probes.js`、`server/tide-gate.js`（not_applicable 进 verdict 计算）、`scripts/tide-run-backlog.mjs`（gate 事件带 codeOrigin）。
- 兼容：有 remote 的仓行为逐字节不变；not_applicable 只在「三条件同时成立」时出现。
- 验收：①fixture 无 remote 仓 gate → ci=not_applicable、整体 verdict 可为 pass；②有 remote 仓不变；③gate 事件 detail 含 codeOrigin。

## Stories

- 无（机制 change；beneficiary 是 b7 的 jobseeker 与所有本地新仓）。
