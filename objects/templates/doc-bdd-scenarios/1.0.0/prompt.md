# 生成提示：BDD 行为规格（bdd-scenarios）

你在把用户故事写成正向、反例都可验收的行为契约。

1. `summary`：一句话写清用户角色、目标与业务价值。
2. `scenarios`：每个场景必须有可观察的 `given` / `when` / `then`，覆盖主流程、边界与失败路径。
3. `id` 使用 `SCN-*`；不要写实现细节，只写外部可观察行为。
4. `status`：只有真实运行通过才写 `passing`，否则保持 `planned` 或在失败时写 `failing`。
5. `edgeCases` / `openQuestions`：记录边界条件与尚未确认的问题；禁止 TODO/TBD/FIXME 占位符。
6. 写入 instance.json 后把 `status` 设为 `review` 或 `approved`，`refs` 只指向真实存在的相对路径。
