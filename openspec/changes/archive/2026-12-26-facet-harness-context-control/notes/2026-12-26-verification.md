# 2026-12-26 核验记录

实现已在 gitee/main `fa181c0a44`（facet/acp-chat.js、AcpChatView.tsx、AcpContextInspector.tsx、acp-chat-client.ts、harness-catalog 等）。
- `node --test lib/harness-catalog.test.js` → tests 15 / pass 15 / fail 0
- `node --test facet/acp-chat.test.mjs` → tests 13 / pass 13 / fail 0
- `node --test facet/web/src/lib/acp-chat-client.test.mjs` → tests 14 / pass 14 / fail 0
- `npm --prefix facet/web run build`：locale 检查通过，随后 `vite: command not found`（本 worktree 无 `facet/web/node_modules`）→ web-build 归 BLOCKED(needs-environment)，非代码失败。
- 2.1 Playwright E2E 需本地 3220 用本树代码重启（当前 3220 由其他 worktree 进程占用），归 BLOCKED(needs-environment)。
