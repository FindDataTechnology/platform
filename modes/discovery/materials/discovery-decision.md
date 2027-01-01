# Discovery 决策手册

## decide（形成可交接决策）
1. 补全必选 `decision-summary` 对象实例：最终决策、依据、被拒绝选项、剩余风险与下一步。
2. 每条决策依据都能追溯到 `exploration-brief` 中的证据或明确的业务约束。
3. 明确下一步是进入实现、继续探索还是停止；如进入实现，列出建议选用的开发模式与验收重点。
4. 列出仍未决的问题及负责验证的条件，避免把不确定性带入实现阶段。
5. 不修改蓝图或历史归档来把探索结论标成已验证；通过 `decision-docs` 门禁并如实输出 `SPRINT_RESULT: DONE` 或 `SPRINT_RESULT: BLOCKED`。
