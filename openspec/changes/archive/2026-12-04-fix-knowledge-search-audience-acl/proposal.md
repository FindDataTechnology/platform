# Proposal

## Why

共享知识页支持 `audience` ACL（`knowledge-sharing-acl`），REST 路由传 `req.user.groups` 做 fail-closed；但**库检索工具 `search_library` 绕过它**：

- `documents-search.js:184-189`：`knowledge.searchConcepts(q, { limit })`——**不传 groups**。
- `server/library-mcp.js:488-491`：concept hits 只用 `conceptInBoundary(h)` 过滤，**不看 audience**；随后合并返回并渲染 title/snippet。
- `audienceAllows(audience, undefined)` 返回 true（`fd-knowledge` 的 `knowledge-store.js:262-266`），于是所有受限共享页对任何用户的智能体可见（至少 title + 160 字 snippet）。

真机（pod 内直接调包，只读）：`listSharedConcepts({})`（无 groups）返回 `acceptance-criteria`、`agent-cluster-implementation`、`notes/zhiyu-loop-private-1202`；`listSharedConcepts({groups:["someone-else@corp.com"]})` 只返回前两个。受限页 frontmatter `audience: aloadtree@gmail.com`、`visibility: team`，body 为「ZHIYULOOPPRIVATE1202 is only for the room owner audience.」——即不含 groups 的 library 路径能拿到该页，REST 路径会过滤。

这是跨用户/跨组知识泄漏，正是 ACL 功能存在的意义。

## What Changes

- 给 library MCP 子进程注入调用者 groups（如 `LIBRARY_GROUPS`），`searchLibrary`/`searchConcepts` 透传 groups。
- `library-mcp.js` 合并 concept hits 前做 `audienceAllows(hit.audience, groups)` 过滤（与 REST 同一条 fail-closed 规则），不只过 `conceptInBoundary`。
- 补回归测试：live 的受限页在 `search_library`（无权限 groups）不出现、有权限 groups 出现。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复 `knowledge-sharing-acl` 在 library 检索路径的实现缺口，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `documents-search.js`（searchLibrary/searchConcepts 透传 groups）。
- `server/library-mcp.js`（concept hits audience 过滤；注入 caller groups）。
- `knowledge-package.js` / cell env（`LIBRARY_GROUPS` 注入）。
- 影响人群：所有用共享知识库检索的用户/智能体；受限页所有者。

**Non-goals**：不改 REST 路径的 ACL（已正确）；不改 `audience` 的语义。
