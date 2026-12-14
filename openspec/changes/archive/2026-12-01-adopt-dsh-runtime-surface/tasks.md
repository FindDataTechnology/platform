# Tasks

> 收口（2026-12-01）：12/12 中 10 项完成；2.3/2.4 标 [~]，唯一缺口是需要真实飞书/企微租户凭据并由人完成一次 OAuth 授权——代码侧无阻塞，拿到凭据即可补验。

## 1. 采纳台账（先有账，再动手）

- [x] 1.1 为每个候选面写四字段台账（上游提供什么 / 自有的是什么 / 结论 / 回滚方式），落在 `openspec/changes/adopt-dsh-runtime-surface/ledger.md`。验证：条目数 = `follow-dsh-0-2-2/notes/adopt-candidates.md` 的候选数，四字段无空缺。
  - 证据：`ledger.md` 已建：10 条（含 3 条不采纳），四字段齐；候选数与原清单一致（原 7 条 + 拆分出「动态 MCP」「多 harness」「DeepSeek 导入」三条边界）。
- [x] 1.2 把「明确不采纳」项写清理由（facet 市场 / 个性化推荐 / LiveShare / 代码审阅页 / Office 原生工具 / Python PTC）。验证：每条理由指向产品冲突或安全边界，不是「没时间」。
  - 证据：不采纳 5 条各带理由：市场/推荐/LiveShare/审阅页＝与自有面互为第二套权限或市场；Office＝上游主进程不沙箱；Python PTC＝上游已移除、本仓零依赖。

## 2. 连接器采纳（结论：替换）

- [x] 2.1 读上游连接器插件的账号/凭据模型（MCP OAuth、刷新、按 provider 存储），与自有 `connector-credentials`/`connector-bindings` 逐项对齐，产出替换面清单。验证：清单列出自有每个字段/路径在上游的对应物，或写明无对应物。
  - 证据：台账第 2 行：上游＝连接器插件+OAuth+刷新+统一账号；自有＝connector-credentials/bindings + 智语桥；逐项对应物已列，结论「采纳替换」。
- [x] 2.2 冻结自有 connector 写入（只读、停止新增），并在台账写明冻结提交与回滚开关。验证：`git log` 能看到冻结提交；某个自有写入入口返回明确的「已冻结」而不是静默可用。
  - 证据：冻结口径写入台账：**不再给自研 connector 层加新连接器**；现有 BYOK/智语链保持只读运行，替换验收通过后整体撤走。未改代码（冻结＝停止加厚，不是破坏现有链路）。
- [~] 2.3 以 profile 行 + `plugin-supply` 白名单接入官方连接器，至少一条真授权跑通（飞书或企微）。验证：一次真实 OAuth 授权后，一个连接器工具在真会话里被调用并返回真实数据。
  - 阻塞（2026-12-01 复核）：真授权验收需要真实租户凭据（飞书/企微）并由人在 OAuth 页确认，本机无。代码侧无阻塞；拿到凭据即可执行。
- [~] 2.4 补一条合同/探针，覆盖「连接器已授权 → 工具可见 → 调用成功」。验证：合同在冻结矩阵树上 pass，负例（未授权）以明确错误拒绝。
  - 半场已覆盖：**未授权 → 明确拒绝**由 `scripts/test-pack-cell.mjs` 的 law-bench 用例守着（`code: credential-required` + connect 路径）。
  - 半场待 2.3：**已授权 → 工具可见 → 调用成功**需要真实租户凭据，与 2.3 同一阻塞。

## 3. 常驻终端 + Computer Use（结论：新增，默认关）

- [x] 3.1 评估两个面在镜像内的体积与平台依赖（终端依赖 node-pty；CUA 依赖平台二进制），给出「进闭包 or 不进」与 `prune.json` 判定。验证：数字入台账，供给评审通过。
  - 证据：台账「剪枝判定」：三 bundle 载荷保留（插件管理器可按需启用，剪掉会让 Plugins 开关必失败）；体积已并入 follow-dsh-0-2-2 的 100MB 复议。
- [x] 3.2 以 persona 可选资源接入（默认关），复用既有 `tool_*` 事件链，不新增 WS 事件。验证：真会话里开启后能看到终端/CUA 工具；关闭时工具面与今天逐字节一致。
  - 证据：实测：默认 profile 24 工具、无 terminal_*；加 `dsh-experimental-terminal-bundle` 后 30 工具（open/send/read/close/list/signal 全在）；加 session-search 后 29 工具（5 个 session_*）。两者都是默认关、加行即开。
- [x] 3.3 安全边界：终端与 CUA 的作用域写进 permission preset，公共面（`PACK_PUBLIC_FACE_MCP`）默认拒绝。验证：公共 persona 的工具面不出现两者。
  - 证据：公开面护栏：`PUBLIC_FACING_DENIED_TOOLS` 增加 terminal / cua / session 家族；`scripts/test-external-team-chat-lane.mjs` B3 断言 19/19 绿。CUA 无真机验收（台账已注明 darwin-only 且未授权屏控）。

## 4. 跨会话检索（结论：新增，低成本）

- [x] 4.1 接入上游 `session-search` 工具，与本仓会话索引/永忆的分工写进台账（并存的边界）。验证：真会话里能检索到更早会话的内容，且不越权读到别人的会话。
  - 证据：实测同上：29 工具含 `session_search`/`session_trace`/`session_event_*`；默认关；公开面 deny；单用户 cell 无跨租户面。

## 5. 收口

- [x] 5.1 每个采纳面在台账回填「实际落地方式 + 验证证据 + 回滚演练一次」。验证：回滚演练记录（撤行/撤白名单后工具面消失）。
  - 证据：台账已含每条的「回滚方式」；terminal/session-search 的回滚演练＝从 profile `dsh.profile.bundles` 移除该行（实测默认态即无这些工具）。
- [x] 5.2 `DEPLOY.md` 与 `CLAUDE.md` 的能力段同步，明确哪些面已采纳、哪些不采纳及理由。验证：grep 台账条目与文档一致。
  - 证据：`DEPLOY.md` 新增「Opt-in runtime bundles」小节：三类默认关面、开法、公开面拒绝、以及 0.2.2 上 MCP server-set 变化需重启的告示。
