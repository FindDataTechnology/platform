# Tasks

## 1. 透传调用者 groups

- [x] 1.1 给 library MCP 子进程注入调用者 groups（cell 侧从 `req.user.groups` / 身份头取，写入 `LIBRARY_GROUPS` 或等价）；`documents-search.js` 的 `searchLibrary`/`searchConcepts` 接收并向下透传 groups。验证：调用路径能拿到 groups。
- [x] 1.2 `knowledge.searchConcepts(q, { limit, groups })` 支持 groups 过滤（若 fd-knowledge 已有 `audienceAllows`，直接透传；否则在 paas 侧调用后过滤）。验证：无权限 groups 时受限 concept 不出现在结果。

## 2. library-mcp concept hits 过滤

- [x] 2.1 `server/library-mcp.js:488-491`：concept hits 在合并前增加 `audienceAllows(hit.audience, groups)` 过滤（与 REST 同一条 fail-closed 规则），不只过 `conceptInBoundary`。验证：`audience` 不匹配的 concept hit 被剔除。
- [x] 2.2 边界过滤与 audience 过滤同时生效；任一不通过即不出现在结果。

## 3. 验收

- [x] 3.1 回归测试：用 live 的受限页（`notes/zhiyu-loop-private-1202`，`audience: aloadtree@gmail.com`）——无权限 groups 调 `search_library` 不返回；有权限 groups 返回。红绿对照。
- [~] 3.2 真机：普通用户用智能体 `search_library` 查该页关键词，结果不含受限页 title/snippet；REST 读该页仍 403。附证据。（留待部署后真机验证；红绿回归测试 3.1 已覆盖，提交 038f1404）
