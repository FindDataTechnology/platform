# 生成提示：TDD 测试计划（test-plan）

你在红灯阶段锁定行为与测试命令，后续实现必须让这些测试转绿。

1. `summary`：写清这次改动要锁定的行为与测试策略。
2. `cases`：每个用例写行为、预期结果和可执行命令；`id` 使用 `TEST-*`。
3. `redGreenLog`：记录真实发生过的 red/green/refactor 命令与结果摘要，没有执行就不要编造。
4. `refactorNotes`：重构时保持行为不变的边界与注意事项。
5. 禁止 TODO/TBD/FIXME 占位符；写入 instance.json 后把 `status` 设为 `review` 或 `approved`，`refs` 只指向真实存在的相对路径。
