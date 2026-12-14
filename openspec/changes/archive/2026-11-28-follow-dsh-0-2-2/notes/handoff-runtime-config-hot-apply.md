# 交接 · 给 `runtime-config-hot-apply`（不修改对方 change，只递证据）

本变更把矩阵钉版从 `0.2.0-rc.2` 翻到 **`0.2.2-rc.5`**，因此那条 change 的任务 0 探针（「钉住的矩阵是否只回答 restart-required」）的**前提已变**，必须重跑一次再决定 MCP 半场去留。

## 已可递的证据（2026-11-28，冻结矩阵树）

- 合同⑱ 在 0.2.2-rc.5 上报告：`plugins/set_enabled` 对可移除 bundle 返回 **`application=applied`**（HMR 现场重建组合，无重启），未知名拒绝保持。相对 0.2.0 时代需要重启的语义，这是**bundle 层**（已组合插件的启停）的活面改善。
- 但那条 change 的探针问的是**形状变化**（新增/移除一个 MCP server），合同⑱ 不覆盖这一半。请按它自己的探针脚本对新矩阵重跑，别把 bundle 层的 `applied` 当成 MCP 增删的答案。
- 复跑落点：`npm run dsh:contracts -- --fresh` 会物化当前矩阵的 scratch 树（`node_modules/.cache/dsh-contracts-tree/<key>`），也可直接对 `/opt/dsh` 跑。

## 再跑时注意的两条 0.2.2 事实

- `model/set` 现在会先做上下文压缩，窗口不足时以 `MODEL_SWITCH_COMPACTION_FAILED` 拒绝切换；活面探针若涉及模型切换，夹具窗口要给够。
- `preset/set` 泊靠语义未变；`AgentPresetRegistry` 仍以 `mount` 为准，另有 `select/recompose` 可用。

## 2026-11-28 追加实测（对你这条 change 更关键）

在翻钉后的 0.2.2 应用树上真跑了一次运行时 MCP 增删：

- `POST /api/extensions/mcp`（一个 stdio MCP server）→ 200，DB 行与 `mcp.patch.yml` 的新行**都写入了**；
- 但随后一次真实回合的 `request/header` 仍是 **74 个工具、没有 `mcp__smoke-mcp__ping`**；
- 重启平台后再跑同一回合 → **75 个工具，新工具在**；删除后重启 → 回到 74。

结论：**cordis HMR 的 `dsh-mcp-client` 热换在 0.2.2 上没有送达**，于是 `dshUpdateMcp` 的 hot-swap 分支变成静默空操作（比 0.2.0 时代更糟，因为用户看不到任何反馈）。这与本 change 设计 D7 的边界一致：live 面归你，我这里只做记录与临时缓解（`DEPLOY.md` 已写明在 0.2.2 上用 `PLATFORM_MCP_HOTSWAP=0` 走重启兜底）。

你那条 change 的「live vs restart」判定层现在有了一条硬数据：**形状变化的新增/移除在 0.2.2 上必须重启**，除非你能找到一个可确认的 live 面（bundle 启停的 `plugins/set_enabled` 是 `application=applied`，但那不是新增 server）。
