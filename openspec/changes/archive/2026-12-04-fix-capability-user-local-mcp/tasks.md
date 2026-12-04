# Tasks

## 1. 红：用户本地 MCP 被误标为确定缺失

- [x] 1.1 `scripts/test-capability-layer.mjs`：索引缺席、不在 roster 的用户本地引用当前返回 `server-unavailable`（断言 `local-unverified` 判红）。

## 2. 推导层区分未知与确定缺失

- [x] 2.1 `lib/capability-layer.js`：`UNRESOLVED_REASON` 增 `local-unverified`；索引缺席 / 索引不可达 ⇒ `local-unverified`；仅显式 `enabled:false` ⇒ `server-unavailable`。
- [x] 2.2 既有断言按新语义更新（缺席不再冒充删除），新增停用与不可达用例。

## 3. 文档化「市场读不到用户本地行」

- [x] 3.1 `docs/capability-check.md` 增判定表：index hit / roster / 显式停用 / 缺席 / 不可达 五态。
- [x] 3.2 `lib/local-binding-servers.js` 注释声明用户本地行不在 roster、原因与出处。

## 4. 读面区分两种状态

- [x] 4.1 `web/src/lib/packs-api.ts`：`PackDetail` 增 `unresolved` 与 `mcpResolution`，新增 `PackUnresolvedRef`。
- [x] 4.2 `CapabilitySection.tsx`：渲染未解析 MCP 引用，按 reason 显示「已停用」/「无法确认」；`PackDetailPage.tsx` 传入 `pack.unresolved.mcp`。
- [x] 4.3 五语 locale 增 `packPage.capability.unresolved{Title,Unknown,Missing}`，JSON 校验通过。

## 5. 验收

- [x] 5.1 `node scripts/test-capability-layer.mjs` 全绿（47/47）。
- [x] 5.2 `openspec validate fix-capability-user-local-mcp --strict` 通过。
- [x] 5.3 五语 locale JSON 可解析、键位在 `packPage.capability` 下。
