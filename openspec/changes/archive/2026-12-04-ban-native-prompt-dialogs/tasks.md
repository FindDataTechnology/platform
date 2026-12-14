# Tasks

## 1. 门禁覆盖 prompt

- [x] 1.1 `scripts/design-lint.mjs`：`native-confirm` 正则追加 `window.prompt(` / 裸 `prompt(`（同既有 confirm 的负向后视排除 `.prompt(` 方法调用）；规则文档注释更新为「原生 confirm + prompt」。
- [x] 1.2 4 处存量直接迁移到 `PromptDialog`，故基线保持空、无需先入基线（迁移后 `grep window.prompt web/src` = 0，基线仍为 0）。
- [x] 1.3 `scripts/test-design-lint.mjs`：加「`window.prompt(` 命中」与「标识符/散文提及不误判」用例。

## 2. 共享输入弹窗

- [x] 2.1 新增 `web/src/components/ui/prompt-dialog.tsx`（`usePromptDialog` hook + 受控 title/label/defaultValue/onConfirm），复用 `ui/dialog` 焦点陷阱/Esc/aria，输入框为首个可聚焦元素（焦点落输入），确认/取消文案默认取 `common.confirm`/`common.cancel`（五语）。
- [x] 2.2 取消/Esc 返回 `null` 不提交；签收覆盖沿用 `if (!reason.trim()) throw` 语义。

## 3. 迁移 4 处

- [x] 3.1 `FlowBoardPage.tsx`（签收覆盖原因）、（退回原因）→ `usePromptDialog`，结果仍作 `override.reason` / `<return>` 参数提交（`sendBack` 回调改 async）。
- [x] 3.2 `KnowledgeWorkspace.tsx`（改名新路径）→ `PromptDialog`（默认值 = 当前 id）。
- [x] 3.3 `OfficeDocsPage.tsx`（新建标题）→ `PromptDialog`（保留按 kind 的默认标题）。

## 4. 契约同步

- [x] 4.1 `openspec/specs/web-operate-states/spec.md`：破坏性操作确认 requirement 措辞扩为 confirm 与 prompt 两类原生对话框全量清零，新增 prompt 阻断与输入对话框语义两个 Scenario。

## 5. 验收

- [~] 5.1 真机 ego：本地 8GB 禁启动全量 app；由 CI + 真机验收（主题化输入框/Esc/焦点行为由 `ui/dialog` 既有契约保证）。
- [x] 5.2 负例：单测证明 `window.prompt(`/裸 `prompt(` 命中；迁移后 `grep window.prompt web/src` = 0（仅 ui/ 注释与 PromptDialog 自身说明），基线保持 0 不回弹。
- [x] 5.3 回归：design-lint 全套 25/25 绿（含 live-tree canary）；注释里无调用括号的 `window.prompt` 字样不误判。
