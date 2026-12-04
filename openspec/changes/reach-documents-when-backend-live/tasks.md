# Tasks

## 1. 门控真源：后端能力优先

- [ ] 1.1 在 `web/src/App.tsx` 把 `/knowledge` 的门控从 `knowledgeDeclared` 扩为 `knowledgeDeclared || documentsEnabled`（`documentsEnabled` 取自 `/api/config`）。仅在两者皆 false 时重定向 `/chat`。
- [ ] 1.2 确认 `documentsEnabled` 已是 `/api/config` 的稳定字段（`server/layout.js` 已透出），不需要新端点。

## 2. 导航入口

- [ ] 2.1 `web/src/components/Sidebar.tsx`：`documentsEnabled` 为真且 `resolvedLayout.declared`/`nav` 不含 knowledge 时，补一个内建「知识库」导航项（复用 `NAV_GLYPH_IDS.knowledge`、`nav.knowledge` i18n）。已装 knowledge 包（declared 已含）时不重复渲染。
- [ ] 2.2 若选「默认装 packs/knowledge bootstrap」路线：(a) 把该 pack 纳入 deployment 默认安装集，验证 declared 自然含 knowledge；并确认老部署升级路径。（二选一，见 proposal §What Changes 4）

## 3. 降级诚实

- [ ] 3.1 `documentsEnabled:false` 时 `/knowledge` 仍重定向、无导航项——不得因本改动而在无后端时露出空文档页。

## 4. 验收

- [ ] 4.1 真机 ego：`/knowledge` 打开即文档页，左侧导航有「知识库」；`/api/documents` 的 14 份 ready 文档**与** `/api/knowledge/pages` 的 258 页 wiki 均可见可检索（演示一条检索）。记录前后对比。
- [ ] 4.2 同上，`/memory` 若其 pack-declared 面同样因 `declared` 为空而不可达、且后端在线 → 同一修法覆盖（memory 后端若未接则按后端诚实隐藏）。
- [ ] 4.2 负例：模拟 `documentsEnabled:false` → `/knowledge` 重定向到 `/chat`、导航无入口。
- [ ] 4.3 回归：装 knowledge 包的部署不出现重复入口；`/documents` 旧路径仍正确重定向到 `/knowledge`（可达时）。
- [ ] 4.4 单测：`knowledgeDeclared || documentsEnabled` 四种真值组合的路由/导航断言。