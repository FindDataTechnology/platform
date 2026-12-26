# 任务：facet-harness-context-control

- [x] 1.1 Harness 适配（catalog opencode acpArgs、握手保存 agentInfo/configOptions/modes、真实配置缓存、effort 传递）
  - 验证：`node --test lib/harness-catalog.test.js` → 15 pass / 0 fail；`node --test facet/acp-chat.test.mjs` → 13 pass / 0 fail
- [x] 1.2 模型/思考选择（setConfigValue / POST sessions/:id/config / 前端 live 切换 / 回合 model+effort）
  - 验证：`node --test facet/web/src/lib/acp-chat-client.test.mjs` → 14 pass / 0 fail
- [x] 1.3 上下文控制（pill 百分比与进度条、上下文详情面板、规则注入开关、compact、contextManifest 持久化）
  - 验证：`node --test facet/acp-chat.test.mjs` → 13 pass / 0 fail（含 context snapshot）
- [x] 1.4 Context 检查器（JSON/Markdown 智能体可读出口、selected turn prompt sections、timeline、握手申报、旧回合 captured:false 降级）
  - 验证：实现文件 `facet/web/src/AcpContextInspector.tsx`、`facet/web/src/AcpChatView.tsx` 已入 main；本工作树补 node_modules 软链后 `npm --prefix facet/web run build` 成功（✓ built in 32.10s），详见 notes/2026-12-26-e2e-3221.md
- [x] 2.1 本地 Playwright E2E（context inspector）
  - 在独立 3221 实例（本工作树 dist + 3212 知库 fixture）跑通：`node /tmp/facet-local-stack/e2e-3221/test-acp-context-inspector.mjs` → `ACP_CONTEXT_INSPECTOR_OK links=ok promptSections=ok timeline=ok legacy=ok harness=ok stats=ok diagnostics=ok copy=ok tabs=ok fetch=ok`，rc=0；证据见 notes/2026-12-26-e2e-3221.md
