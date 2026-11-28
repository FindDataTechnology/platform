# 功能借用候选清单（→ 另立 `adopt-dsh-runtime-surface`，本变更不实现）

按价值排序，来源是 0.2.2/0.2.3-alpha release notes 与本仓盘面对照（详见 change 提案的「非目标」段）。

1. **动态 MCP 注册/摘除 + patch HMR**（与 `runtime-config-hot-apply` 是否合并由那条 change 决定；证据见 handoff 笔记）。
2. **官方连接器插件 + MCP OAuth + 统一账号管理**（飞书/企微/钉钉/腾讯文档/Notion/Linear）：与本仓 `connector-credentials` / `connector-bindings` / 智语桥重叠，先冻结自研再借。
3. **常驻终端**（侧栏可接管，终端内容进模型上下文）——当前 bash 是一次性。
4. **Computer Use**（`dsh-cua-bundle` + `cua-mcp`，macOS 有二进制、Windows 实验性）——本仓只有浏览器车道，无系统级键鼠。
5. **跨会话检索工具**（`dsh-experimental-session-search`）——补 永忆 的工具面。
6. **DeepSeek 聊天记录导入**（`dsh-deepseek-chat-import`）。
7. **多 harness 零件**：官方 Claude Code / Codex 组合包 + `subagent_oar`（把任务交给本机 CLI）——萬星多底座的现成件。

**明确不借**：官方插件市场 / 个性化推荐 / LiveShare / 代码审阅页（与 facet、session-share、工作台冲突）；Office 原生工具（上游在主进程解析、不在沙箱，本仓保留自有 python 层）；Python PTC（上游已移除，本仓无生产依赖）。
