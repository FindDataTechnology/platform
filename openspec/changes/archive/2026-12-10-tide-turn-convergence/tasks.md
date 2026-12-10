# Tasks

## 1. 收敛观测

- [x] 1.1 `agent-runner/acp-task-runner.js::runTask` 暴露每轮结果：adapter 收敛原因（stopReason）、是否产出交付物（由 dispatch 侧探测）、文本。不改 turn 协议。
- [x] 1.2 收敛判据函数（纯函数、可单测）：入参 = 收敛原因 + 交付物观测 + 任务声明，出参 = `converged | not_converged | inconclusive`；不看文本长度。
- [x] 1.3 单测：只开场且无交付物 → not_converged；有白名单文件改动/分支提交 → converged；声明"无需交付物"的问答任务 → converged。

## 2. 续跑与结算

- [x] 2.1 `server/tide-dispatch.js` 结算前插入收敛判定：未收敛 → 同 attempt 内续派下一轮（带"进度未完成、继续"+上轮进度），轮数上限默认 3（可配）。
- [x] 2.2 续跑用尽仍未收敛 → `settleTask(reason:"incomplete")`；`incomplete` 复用既有终态词表（不新造），与 interrupted 同族（不计失败率、读面显示"未跑完"）。
- [x] 2.3 `task_events` 记每轮收敛原因；evidence 含交付物观测。
- [x] 2.4 单测：续跑后收敛按收敛结算；续跑用尽记 incomplete 且状态非 done。

## 3. 流式噪声

- [x] 3.1 `agent-runner/harness/acp.js` 对未知 stream-json subtype（含 `thinking_tokens`）静默 continue，移除逐条 `Unexpected case` 打印。
- [x] 3.2 单测：注入未知 subtype，断言无噪声日志、已知事件处理不变。

## 4. 验收

- [x] 4.1 复现"只回开场即 end_turn"的假回合：dispatch 不再 ok，续跑或记 incomplete（对真 claude-code-acp 跑一次）。
- [x] 4.2 真实干完的回合仍正常 ok。
- [x] 4.3 `openspec validate tide-turn-convergence --strict` 通过。

## 5. 复核补洞（2026-12-10，真跑本 change 的卡时撞出来的两个假阴性）

两个缺陷都是**观测方向的假阴性**：不是放过假绿，而是把真交付判成"没交付"，于是每张卡都烧满 3 轮续跑、最后记 `incomplete`。证据是这张卡自己的续跑提示：`白名单命中文件 0 个；分支相对基线 未知`，而工作区里这 5 个 openspec 文件确实在。

- [x] 5.1 白名单条目支持 SCOPE，不再是纯字符串相等：`./` / `.` / `*` / `**` = 全树，`dir/` / `dir/**` / `dir/*` = 子树，其余仍精确匹配单文件。`server/tide-convergence.js:146-181`（`WHOLE_TREE` / `whitelistScopeOf` / `whitelistMatches` / `fileInWhitelist`），探针改用它的地方 `server/tide-convergence.js:250`。
  - 为什么必须修：`facet/board-dispatch.js:661` 给每张 board 卡写 `fileWhitelist: ["./"]`（"仓库根就是声明范围"），change 卡写 `openspec/changes/<id>/`；纯相等匹配把这两种条目读成"匹配不到任何路径"。
  - 实测（同一棵树、同一条目表）：修前精确相等命中 `0` 个 openspec 文件 → `observed:false / reason:no_deliverable` → `not_converged`；修后 `observed:true / reason:deliverable_observed`，`files` 6 个。
- [x] 5.2 续跑提示真的带上"已观测到的进度"：`classifyConvergence` 把观测（reason/files/commits）挂在 verdict 上，`server/tide-convergence.js:91-96`。此前 verdict 只有布尔 `observed`，`buildTideContinuePrompt`（`server/tide-task-card.js:390`）读 `verdict.deliverable` 恒为 `undefined`，于是**每一轮**都说"命中 0 个 / 分支未知"。
- [x] 5.3 单测：`server/tide-convergence.test.js:386`（作用域匹配纯函数）、`:419`（真 git 工作区、`./` 与 `dir/` 都认、空树仍不算交付）、`:468`（续跑提示带真实数字；真空交付仍如实说 0）。
- [x] 5.4 顺手清掉 `server/tide-dispatch.js:540-546` 的重复注释块（`e2a2f5012` 合并残留，前一段还写着旧结论 `turn_timeout`，与下面 `incomplete` 的代码相反）。
- [x] 5.5（2026-12-10 已修：`server/tide-gate.js` 改用 `fileInWhitelist`——`./` 目录作用域现在覆盖子树，`./` 卡通过、真越界仍 fail，两向都有实测）**交给 `wire-tide-gate-verdict-into-settle` 那条线**（本 change 不动）：`server/tide-gate.js:95` 的 `file-whitelist` 检查也是 `whitelist.includes(f)`，同一个假阴性——`./` 会把**所有**改动判成"范围外"。现在因为 change-bound 卡把越界降级成 `unknown` 才没炸；非 change-bound + 目录作用域会直接 `fail`。修法：改用 `fileInWhitelist`。

## 复核记录（2026-12-10）

- 复跑：`node --test server/tide-convergence.test.js` → `tests 18 / pass 16 / fail 0 / skipped 2`。两条 skip 是 2.4 的 dispatch 用例：本机没有 `node_modules`，`lib/wave-ledger.js` 的 `better-sqlite3` 解析不到（`ERR_MODULE_NOT_FOUND`），用例带原因 skip 而不是假绿；CI（`npm ci` 后）是它们的判场。
- 复跑：`node --test test/acp-stream-subtypes.test.mjs` → `tests 2 / pass 2 / fail 0`（3.1/3.2）。
- `server/tide-dispatch.test.js` 在本机加载不了：`dsh-bridge.js` 缺 `@deepseek-ai/dsh-sdk-client`（`ERR_MODULE_NOT_FOUND`，与本次改动无关，CI 覆盖）。
