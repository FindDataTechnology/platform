# 任务：facet-harness-context-control

- [x] 1.1 Harness 适配（catalog opencode acpArgs、握手保存 agentInfo/configOptions/modes、真实配置缓存、effort 传递）
  - 验证：`node --test lib/harness-catalog.test.js` → 15 pass / 0 fail；`node --test facet/acp-chat.test.mjs` → 13 pass / 0 fail
- [x] 1.2 模型/思考选择（setConfigValue / POST sessions/:id/config / 前端 live 切换 / 回合 model+effort）
  - 验证：`node --test facet/web/src/lib/acp-chat-client.test.mjs` → 14 pass / 0 fail
- [x] 1.3 上下文控制（pill 百分比与进度条、上下文详情面板、规则注入开关、compact、contextManifest 持久化）
  - 验证：`node --test facet/acp-chat.test.mjs` → 13 pass / 0 fail（含 context snapshot）
- [x] 1.4 Context 检查器（JSON/Markdown 智能体可读出口、selected turn prompt sections、timeline、握手申报、旧回合 captured:false 降级）
  - 验证：实现文件 `facet/web/src/AcpContextInspector.tsx`、`facet/web/src/AcpChatView.tsx` 已入 main；本工作树缺 `facet/web/node_modules/.bin/vite`，`npm --prefix facet/web run build` 在本工作树 BLOCKED(needs-environment)（其他 worktree 构建通过后已随 `fa181c0a44` 合入）
- [ ] 2.1 本地 3220 Playwright E2E（context inspector / stage10）
  - **BLOCKED(needs-environment)**：需本地 3220 从包含本 change 的代码启动并配置知库 HTTP 面；当前 3220 由其他 worktree (paas-tide-local-wt) 进程占用。解除条件：用本树重启 3220 后跑 `/tmp/facet-local-stack/test-acp-context-inspector.mjs` 与 `test-acp-stage10.mjs` 并附输出。
