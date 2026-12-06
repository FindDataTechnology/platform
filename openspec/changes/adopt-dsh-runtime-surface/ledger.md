# 采纳台账（adopt-dsh-runtime-surface）

四字段：**上游提供什么** / **自有的是什么** / **结论** / **回滚方式**。
实测环境：2026-11-28，本机平台安装树（dsh 0.2.2-rc.5），探针见文末。

| # | 上游面 | 自有面 | 结论 | 回滚 |
|---|---|---|---|---|
| 1 | 动态 MCP 注册/摘除；`plugins/set_enabled` bundle 层热生效（合同⑱：`application=applied`） | `dsh-profile.js` 重写 patch + `dshBridge.restart`；`runtime-config-hot-apply` 在途 | **采纳并存**：bundle 启停已可用；**新增/移除 MCP server 仍必须重启**（0.2.2 上 HMR 不送达 server-set 变化，见 `follow-dsh-0-2-2` 归档笔记） | 无（未接线） |
| 2 | 官方连接器插件（飞书/企微/钉钉/腾讯文档/Notion/Linear/腾讯会议）+ MCP OAuth + 凭据自动刷新 + 统一账号管理 | `connector-credentials.js` / `connector-bindings.js` / 智语 WeCom·Feishu 桥 | **采纳替换**（连接器凭据面），但**真授权验收未做**：需要真实租户凭据，任务 2.3 阻塞 | 关插件、恢复自行 connector 写入 |
| 3 | 常驻终端（`dsh-experimental-terminal-bundle`：侧栏终端，agent 长命令 + 用户可接管） | 无（`bash` 是一次性工具） | **采纳并存，默认关**：实测默认 24 工具 → 开 bundle 30 工具（`terminal_open/send/read/close/list/signal`）；公开面已 deny | 从 profile `dsh.profile.bundles` 移除该行 |
| 4 | Computer Use（`dsh-cua-bundle`，声明 `platforms: ["darwin"]`） | 浏览器车道（Playwright MCP，A1） | **采纳并存，默认关**；Linux cell 不该提供。**未做真机验收**（需屏控授权） | 同上（移除 bundle 行） |
| 5 | 跨会话检索（`dsh-experimental-session-search`：`session_search`/`session_trace`/`session_event_*`） | 会话索引投影（ADR-0021）+ 永忆 | **采纳并存，默认关**：实测 24 → 29 工具；公开面已 deny；单用户 cell 无跨租户面 | 移除 bundle 行 |
| 6 | DeepSeek 聊天记录导入（`dsh-deepseek-chat-import`） | 无 | **不接线**（产品决策：不主动引导外部历史导入）。可装但默认不推荐 | n/a |
| 7 | 多 harness 零件（`dsh-subagent-claude-code` / `dsh-subagent-codex` 组合包） | 萬星多底座矩阵（自研） | **采纳并存，默认关**；已在官方 bundle 列表，未验收 | 移除 bundle 行 |
| 8 | 官方插件市场 / 个性化推荐 / LiveShare / 代码审阅页 | facet 市场 / `session-share` / 工作台 | **不采纳**：与自有面互为第二套权限或第二套市场 | n/a |
| 9 | Office 原生工具（主进程解析，不在沙箱） | 自有 python office 层 | **不采纳**：安全边界（上游文档明确不在沙箱内） | n/a |
| 10 | Python PTC | 无生产依赖 | **不采纳**：上游 0.2.3 已移除；本仓零依赖 | n/a |

## 实测证据

- 默认 profile 的模型请求头：**24 个工具**，无 `terminal_*` / `session_*`。
- 加 `dsh-experimental-terminal-bundle`：**30 个工具**，六个 `terminal_*` 全在。
- 加 `dsh-experimental-session-search`：**29 个工具**，五个 `session_*` 全在。
- `plugins/list` 已列出三者（默认 off），所以「采纳」不需要新增供给通道，只需要：默认关 + 公开面 deny + 台账。
- 公开面护栏：`PUBLIC_FACING_DENIED_TOOLS` 新增 terminal / cua / session 家族，
  由 `scripts/test-external-team-chat-lane.mjs`（B3）断言（19/19）。

## 剪枝判定（任务 3.1）

三个 bundle 的载荷**保留**：它们是插件管理器可按需启用的官方 bundle（`plugins/list` 会列），
剪掉会把 Plugins 页的开关变成必失败。体积影响已计入 `follow-dsh-0-2-2` 的剪枝复议
（`dsh-experimental-*` 合计 100 MB，未新增剪枝条目）。
