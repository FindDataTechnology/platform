story: none
story_exempt_reason: "一次性事故修复：恢复既有判据 us-tide-deliverable-must-be-reachable 的完整性——rescue 必须原子（测试+实现同批），否则孤儿测试永久红 CI。"
---

# Proposal: fix-incomplete-rescue-orphan-tests — rescue 必须原子，孤儿测试不再永久红 CI

## Why（2026-12-17 夜实测，两例同族）

**例 1**：`9a2b987fa rescue(tide-ci-ancestry-resolve)` 把 lane 的
`server/tide-gate-probes.ancestry.test.js` 捞进 main，但同批的**实现**
（`ciVerdictOfRuns`/`snapshotBaseOf`/`snapshotCommitsOf` 三个导出）没落地——
main 上测试 import 立刻 SyntaxError，CI shard 7/3/5/1 + gates 全红。

**例 2**：`177e1db7c rescue(add-tide-memory-domains)` 同样只捞了
`scripts/test-tide-verdict-page-prompt.mjs`（14 用例判定 `verdictPageMetaLine`
接线），而两个接线点（`server/tide-task-plan.js` 的 combined judge、
`scripts/tide-run-backlog.mjs` 的 reviewer prompt）都**不在 main**——测试
无法运行，且这份"done"的卡其实交付未落。

**共同形态**：rescue 是「从 lane 分支抢救文件」，但**按文件列表逐个捞**——
测试文件常在实现之前被列出，或实现文件改名/移动后匹配不上，于是只捞了测试。
孤儿测试不是 flake，它每次 CI 都红，是永久性污染。

## What Changes

1. **`scripts/rescue-from-lane.mjs` 增原子性检查**：捞出文件后，对所有
   `test-*.mjs` / `*.test.mjs` 跑一次**静态 import 解析**（正则扫
   `import {...} from './x'`，比对该模块实际 export）；发现孤儿 → **本次
   rescue 拒绝提交**并列出缺失导出（对着哪条 lane 分支、哪个文件补）。
2. **CI 侧兜底闸**：`scripts/check-orphan-test-imports.mjs`（新）——CI 的
   gates job 跑它，扫全仓测试文件的 import，孤儿即红并点名。这是最后一道：
   即便有人绕过 rescue 直接 push，孤儿测试也进不了 main。
3. **不做**：不改测试文件本身；不改各 change 的既有实现。

## 判据（带负例）

1. 原子性检查：构造一个有孤儿 import 的测试文件 → rescue 拒绝并列出缺失导出；
   补上实现文件 → 通过。
2. CI 闸：在当前 main（孤儿已 skip）跑 `check-orphan-test-imports` → 绿；
   人为把 skip 去掉（恢复那个 import）→ 红并点名
   `test-tide-verdict-page-prompt.mjs: reviewerPromptFor`。
3. 负例：合法 re-export（`export * from "pkg"`）不误报——扫描器跟随一层
   re-export 目标（今晚 97 个「孤儿」里 95 个是 re-export 假阳性，这条必须钉住）。
