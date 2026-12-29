# Tasks: ability-acp-local-loop

- [x] 6.1 先读 `facet/acp-credential-provider.js`、`facet/acp-chat.js` 与 `facet/acp-chat.test.mjs` 的 `FAKE_AGENT_SOURCE`/`spawnSpecFor` 模式；新增 `scripts/ability-acp-local-loop.mjs`：临时目录 + `openFacetDatabase` + `createAbilityStore` 发布 `local-loop-ability` 1.0.0/1.1.0；启动 127.0.0.1 stub 网关实现真实 credential provider 的调用路径并生成 env；真实 `AcpChatSession` + 假 ACP agent 子进程跑完整回合；按 proposal 断言 env、prompt、digest、通道晋级刷新、回滚、同 mountId，覆盖 `claude-code` 与 `doubao-acp`。
- [x] 6.2 脚本支持 `--json` 输出 `{ ok, checks, digests, harnesses }`，失败非零退出；确保所有子进程/session/HTTP server 在 finally 中关闭，临时目录清理。
- [x] 6.3 新增 `test/ability-acp-local-loop.test.mjs` 用 `node:test` 执行脚本并断言 `ok===true`，不触网、不读生产凭据；顺带运行现有 `facet/acp-chat.test.mjs`、`facet/acp-credential-provider.test.mjs` 回归。
- [x] 6.4 更新 `docs/ability-layer.md` 增加本地闭环验证章节与边界说明；运行 `node test/ability-acp-local-loop.test.mjs`（或 `node --test`）、`openspec validate ability-acp-local-loop --strict` 全绿，结束时 `SPRINT_RESULT: DONE` 与摘要。