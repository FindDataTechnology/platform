# Proposal

## Why

`web-operate-states` 明确要求破坏性/需输入操作走主题化的 `ConfirmDialog`，并「浏览器原生 `confirm()` 与 `window.confirm` MUST 全量清零」，由 `scripts/design-lint.mjs` 的 `native-confirm` 规则守。但该规则**只匹配 `window.confirm(` / 裸 `confirm(`，完全不匹配 `window.prompt`**——于是原生 prompt 对话框成了门禁盲区，仍在生产代码里使用。

真机 / 代码取证（2026-12-04）：

- `web/src/pages/FlowBoardPage.tsx:466` 与 `:475`：签收覆盖原因用 `window.prompt("…原因")`；退回原因用 `window.prompt`。
- `web/src/components/knowledge/KnowledgeWorkspace.tsx:490`：页面改名用 `window.prompt("新的页面路径…")`（同文件 :153 注释自己说「a themed ConfirmDialog instead of window.confirm」——却在改名处用了 prompt）。
- `web/src/pages/OfficeDocsPage.tsx:81`：新建文档标题用 `window.prompt("文档标题", …)`。
- `scripts/design-lint.mjs:145-146` 的 `native-confirm` 正则仅 `window\.confirm\(|(?<!… )confirm\(`——**没有 `window.prompt`**；`grep window.prompt` 0 命中规则。

后果一致性问题：这些面在浏览器里弹出**原生、不可主题化、不可 i18n 装饰、阻塞式**的对话框，与全站 kbd/aria、主题、i18n、可访问性（原生 prompt 无法自定义焦点/标签）都不一致；且门禁声称「清零原生对话框」却没覆盖 prompt，等于契约与守卫同时漏了一个入口。流程签收（签收/退回原因）是主人高频、后果重的操作，尤其不该用原生 prompt。

## What Changes

1. **补门禁**：`scripts/design-lint.mjs` 的 `native-confirm` 规则扩展为同时匹配 `window.prompt(`（并纳入基线棘轮，存量 4 处先入基线、逐批清零）；规则名或文档说明改为覆盖 confirm+prompt（原生对话框）。
2. **迁移 4 处原生 prompt** 到主题化输入弹窗（`ConfirmDialog` 的输入变体，或新增一个 `PromptDialog`/带输入框的 Dialog，复用 `ui/dialog` 焦点陷阱与 aria）：
   - `FlowBoardPage` 签收覆盖原因、退回原因（两处）——输入后作为 `override.reason` / `return` 参数。
   - `KnowledgeWorkspace` 页面改名（新路径）。
   - `OfficeDocsPage` 新建文档标题。
3. **契约同步**：`web-operate-states` 的「原生 confirm 全量清零」措辞扩为「原生确认/输入对话框（confirm **与 prompt**）全量清零」，Scenario 覆盖 prompt。

## Impact

- 能力：`web-operate-states`、`design-lint` 棘轮门、`ui/dialog`。
- 文件：`scripts/design-lint.mjs`（规则 + 基线）、`scripts/design-lint-baseline.json`、`scripts/test-design-lint.mjs`、`web/src/pages/FlowBoardPage.tsx`、`web/src/components/knowledge/KnowledgeWorkspace.tsx`、`web/src/pages/OfficeDocsPage.tsx`、可能的共享 `ui/PromptDialog`。
- 真源：不改任何后端；纯前端交互替换 + 门禁扩展。输入结果字段名保持（`override.reason` 等），不改接口。
- 风险：低—中——4 处交互替换 + 一条 lint 规则。要回归：签收覆盖/退回仍能拿到原因并提交；改名/新建标题仍生效；lint 基线收紧不误伤（`window.prompt` 在注释/字符串里不误判）；现有 `ConfirmDialog` 行为不变。
- 负例自证：新增一处 `window.prompt` → design-lint 判红并指文件名；迁移后该面弹出的是可主题化、可关闭（Esc）、焦点落输入框的 Dialog，而非原生 prompt。
