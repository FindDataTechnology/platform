# Dogfood 发现（2026-12-11，tide-schema 第一次真跑）

## F1. `command-succeeds` 不执行命令，`command:` 字段无消费者

**现象**：tasks.yaml 的 acceptance 写 `{kind: command-succeeds, command: "node --test test/tide-admit.test.mjs"}`，worker 实际完成且命令手跑 9/9 绿，gate 仍判 `acceptance: fail`。

**根因（源码）**：
- `facet/acceptance/acceptance.js:172` `command-succeeds` 求值读 `ev.success === true`；
- `server/tide-acceptance-probe.js:84` `success` 来自 evidence 的 `success` 布尔或 `exitCode === 0`；
- facet-chat runner 不回传退出码 → `success=false` → 永远 fail；
- 评估器从不执行 `assertion.command`（该字段在全链无读取者）。

**结论**：tasks.yaml 的 acceptance 只能用**能读工作区**的 kind（`file-contains` / `artifact-exists`）；「跑命令」类判据在这个版本不存在。选项：
1. （本 change 采用）计划改用 `file-contains`——判「测试文件存在且含目标断言内容」，与 openspec strict、CI 探针合起来仍是真实交付证据；
2. （后续 change 提案）gate 探针增 `run-command` kind：在工作区执行声明命令、读真实退出码——需要 fail-closed 的超时/白名单设计与负例，不在本轮。

**连带**：worker 在 tasks.md 里写的验证记录（手跑 9/9）是有效的人读证据，但 gate 不认 tasks.md（本来就不该认）。两层证据并存是设计内的。

## F2. 注册后改计划不会重判

acceptance 在 `registerTideCard` 时烤进台账行；改 tasks.yaml 不改变已注册卡的判据。修正路径 = 删卡重注册重派（worktree 改动保留，worker 会快速收敛）。已在本次 dogfood 验证。

## F3. in-flight 闸对「自己的刚提交树」也报

change 文档提交后 <120s 再派发会被 REPO_IN_FLIGHT 挡（recent commit 判据）。自己的树加 `--allow-in-flight` 是正确用法；不是 bug，但文档里应写明该窗口。
