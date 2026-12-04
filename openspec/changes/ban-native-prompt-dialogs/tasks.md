# Tasks

## 1. 门禁覆盖 prompt

- [ ] 1.1 `scripts/design-lint.mjs`：`native-confirm` 正则追加 `window\.prompt\(`（可用负向后视排除 `\.prompt(` 方法调用误判，同既有 confirm 写法）；规则文档注释更新为「原生 confirm + prompt」。
- [ ] 1.2 `scripts/design-lint-baseline.json`：先把现存 4 处（FlowBoardPage×2、KnowledgeWorkspace、OfficeDocsPage）入基线（存量放行），迁移后 `--update-baseline` 收紧到 0。
- [ ] 1.3 `scripts/test-design-lint.mjs`：加「`window.prompt(` 命中」与「注释/字符串内不误判」用例。

## 2. 共享输入弹窗

- [ ] 2.1 新增 `ui/PromptDialog`（或给 `ConfirmDialog` 加输入变体）：复用 `ui/dialog` 焦点陷阱/Esc/aria；受控 title/label/defaultValue/onConfirm(value)，主题化、可 i18n。
- [ ] 2.2 取消不提交；确认空值时按调用处语义（如签收覆盖要求非空原因——沿用现 `if(!reason.trim()) throw` 的「取消无原因」语义）。

## 3. 迁移 4 处

- [ ] 3.1 `FlowBoardPage.tsx:466`（签收覆盖原因）、`:475`（退回原因）→ `PromptDialog`，结果仍作 `override.reason` / 退回参数提交。
- [ ] 3.2 `KnowledgeWorkspace.tsx:490`（改名新路径）→ `PromptDialog`（默认值 = 当前 id）。
- [ ] 3.3 `OfficeDocsPage.tsx:81`（新建标题）→ `PromptDialog`（保留按 kind 的默认标题）。

## 4. 契约同步

- [ ] 4.1 `web-operate-states` 的破坏性操作确认 requirement 措辞扩为「原生确认/输入对话框（confirm 与 prompt）全量清零」，Scenario 覆盖 prompt（若走 spec-sync；否则在本 change 的 delta 里注明）。

## 5. 验收

- [ ] 5.1 真机 ego：签收需覆盖原因时弹主题化输入框（非原生 prompt），Esc/取消可用、焦点落输入、五语标签；提交后签收成功。改名/新建标题同。前后截图。
- [ ] 5.2 负例：新增 `window.prompt` → design-lint 判红指名文件；迁移 4 处后 `grep window.prompt web/src` = 0，基线收紧为 0 不回弹。
- [ ] 5.3 回归：`ConfirmDialog` 既有用例绿；lint 全绿；注释里的 “window.prompt” 字样不误判。