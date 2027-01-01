# 生成提示：Spec-Driven 规格（spec-driven-spec）

你在实现前锁定规格契约，避免边写边猜需求。

1. `summary`：一句话写清本次规格交付的目标与边界。
2. `goals` / `nonGoals`：明确要达成什么，也明确这轮不解决什么。
3. `requirements`：每条需求使用 `REQ-*` 编号，必须写可检查的 `acceptance`。
4. `interfaces`：涉及 API、命令、文件或事件时写清输入输出与行为契约。
5. `verification`：给出能真实执行的验证命令与预期结果，不伪造通过。
6. 禁止 TODO/TBD/FIXME 占位符；写入 instance.json 后把 `status` 设为 `review` 或 `approved`，`refs` 只指向真实存在的相对路径。
