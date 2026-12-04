# Proposal

## Why

文档库（知识库 / Knowledge）在后端**两类内容都完全可用**、却**用户根本到不了**：`/knowledge` 直接重定向到 `/chat`，左侧栏也没有「知识库」入口。

真机取证（2026-12-04，ego-browser，aloadtree 身份）：

- `/api/config`：`documentsEnabled: true`（文档后端在线）。
- `/api/documents`：返回 **14** 份文档，全部 `status: "ready"`（已索引、可 RAG 检索）。
- `/api/knowledge/pages`：返回 **258** 页知识库 wiki（含 ADR、验收标准、`status/visibility/audience/verifiedBy` 等完整字段），`/api/knowledge/search` 200 可用——即知识库**双后端**（文档 RAG + wiki 258 页）都在线。
- 但 `/knowledge` 与 `/documents` **均重定向到 `/chat`**；左侧栏 12 个导航项里**没有 knowledge**；`/memory` 同样重定向（另一个 pack-declared 面）。
- 根因：`web/src/App.tsx:178,516` 用 `knowledgeDeclared = navDeclared("knowledge")` 门控路由，`navDeclared` 读 `resolvedLayout.declared`；而 `packages/core/src/lib/surfaces.ts:48-62` 明确 `knowledge` 是 **pack-declared**（来自 `packs/knowledge` bootstrap pack），不在工厂 `NAV_SURFACES` 里。本部署 `resolvedLayout.declared`（nav）为 **空**、`/api/packs` 里**没有** knowledge 包（`knowledgePacksInstalled: []`）——于是 `declared` 不含 knowledge → 路由重定向、导航项消失。
- 讽刺点：`packages/core/src/lib/surfaces.ts:61` 的注释自己写着「Its backend is unaffected (fd-knowledge wires at boot)」——后端确实在线（14 份文档），但前端把「面」绑在了 pack 声明上，pack 没装就整面消失。

用户已经在用（有 ready 文档），却没有入口进文档库去看/管/检索——已采集的 RAG 能力被锁在无门之后。这是「后端能力存在但面不可达」的一类需求缺口。

## What Changes

让「文档库面」的可见性以**后端能力**为准，而不是单靠 pack 声明：

1. **路由可进**：当 `documentsEnabled === true`（或 `/api/documents` 可达且非空）时，`/knowledge` 应渲染 `DocumentsPage`，不再仅因 `declared` 缺失就重定向。
2. **导航项**：`documentsEnabled` 为真时，导航里提供「知识库」入口（若坚持 pack-declared 模型，则在 bootstrap 缺失但后端在线时**自动补**一个内建入口，或把 `packs/knowledge` 纳入默认安装集）。
3. **诚实降级**：仅当后端确实不可用/未启用时才隐藏该面；后端在线而面被 pack 声明挡住的情况不得出现（这正是当前 bug）。
4. 选定实现二选一并说明：**(a)** 默认装 `packs/knowledge` bootstrap（让 declared 自然含 knowledge）；**(b)** 路由/导航在后端在线时回退到内建 knowledge 面（不依赖 pack）。倾向 (b)，因它不引入「必须装某包才能用已在线能力」的隐式依赖。

## Impact

- 能力：`knowledge`（文档 RAG 面）、`pack-declared-builtin-surfaces`、`layout`/`resolvedLayout`。
- 文件：`web/src/App.tsx`（`knowledgeDeclared` 门控 → 叠加 `documentsEnabled`）、`web/src/components/Sidebar.tsx`（补内建 knowledge 项的后端在线回退）、可能 `server/layout.js`（`documentsEnabled` 已透出，确认可作门控真源）、`packages/core/src/lib/surfaces.ts`（若选 (a) 改默认安装集）。
- 风险：低—中——只影响一个面的可见性。要回归：`documentsEnabled:true` 时 `/knowledge` 可达且有导航入口；`documentsEnabled:false` 时仍隐藏/重定向；pack-declared 部署（已装 knowledge 包）行为不变、不重复入口。
- 负例自证：构造 `documentsEnabled:true` 且 `declared` 为空（本部署现状）→ `/knowledge` 渲染文档页、导航有入口；构造 `documentsEnabled:false` → 仍重定向、无入口。
