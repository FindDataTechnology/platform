# Tasks — add-kf-agent-tools

- [x] 1.1 `server/archive/kf/mcp.js`：`TOOLS`（四个只读工具）+ `createKfTools({db}).call(name,args)` + `buildServer` + `openKfDbFromEnv`
- [x] 1.2 `kf_messages` 默认走 `kfAgentInput`（只 `peer` + 附件正文）；`includeSelf` 才带本方，系统事件仍丢
- [x] 1.3 `kf_attachment` 只查已落库正文，取不到返回 `state` + `reason`
- [x] 1.4 `console.log` 重定向到 stderr（stdout 只有 JSON-RPC）
- [x] 2.1 `mcp.example.json` 增 `kf` 条目：`node server/archive/kf/mcp.js`，`KF_DB` 走 `envRefs`（diff 仅 10 行插入）
- [x] 3.1 用例：四个工具名精确相等、各自有 description+inputSchema；名字里无 send/reply/pull/download；未知工具明确拒绝
- [x] 3.2 用例：默认只给客户发言、`includeSelf` 才带本方且系统事件始终不出现、未知会话明确拒绝、缺参拒绝
- [x] 3.3 用例：附件正文随消息带出（kind/chars/truncated/text）；未抽取带 status+reason 且 `text` 为 undefined
- [x] 3.4 用例：检索命中附件标 `matchedIn:"attachment"`、默认不搜本方；条数上限被夹
- [x] 3.5 用例：stdio `initialize` + `tools/list` 通，stdout 全为 JSON-RPC（非 JSON 行数为 0）
- [x] 3.6 用例：会话列表带 48h 窗口（2 小时前 → hoursLeft≈46；从未发言 → `open:false` 且 reason 含「从未发言」）
- [x] 3.7 用例：空库启动不报错（列表/检索返回 `[]`，按 id 取消息明确拒绝）
- [x] 4.1 反向注入两处，均证明能红且还原 `diff` 为空：
  - 默认分支改成 `listKfMessages` 不过滤 → 「默认只返回客户发言」红
  - 重定向之后往 stdout 打一行 → 「stdout 只有 JSON-RPC」红
- [x] 5.1 文档：`docs/wecom-kf-activate.md` 增 §4.3「挂上 MCP，让 agent 自己读」（四工具表 + 三条必知 + 两条自检）；两条自检命令**都真跑过**：`mcp.js < /dev/null` 静默退 0、`node --test scripts/test-kf-mcp.mjs` 17 绿
- [x] 6.1 `node --test scripts/test-kf-mcp.mjs` 17/17 绿；kf 全量回归 15 个文件 **211 条全绿**
- [x] 6.2 `openspec validate add-kf-agent-tools --strict` 通过
