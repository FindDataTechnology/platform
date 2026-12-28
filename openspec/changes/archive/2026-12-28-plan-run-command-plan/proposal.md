[AI 执行计划 plan-run-command-plan] 为 facet CLI 增加 `facet plan run --file <goal.json> --repo <repo> [--harness doubao] [--out plan.json]` 子命令：复用现有 runPropose 生成并保存执行计划，再对生成的 planId 复用 runApply 物化到 Tide 台账，最后返回包含 planId、applied、summary 的 JSON。保持现有 propose/apply/status 行为不变，补充 CLI 测试与 docs/ai-work-plan.md 文档。

计划完成判据：node --test test/execution-plan-cli.test.mjs 通过；facet/cli/plan-commands.mjs 中已注册 run 子命令并可经 facet plan run 调用
执行模式：single_session
合并模式：manual