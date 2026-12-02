# Tasks

## 1. 前端守卫

- [x] 1.1 `AssistantPicker.agentRow`：`const locked = !canCompose && Boolean(a.packId)`；`disabled` 加 `locked`，`title` 用 `chat.assistant.composeLocked`，角色行下渲染同一文案（10px muted）。验证：`biome check web/src/components/AssistantPicker.tsx` 干净；阅读渲染分支确认 blank 会话不受影响。
- [x] 1.2 `chooseAgent`：`if (locked)` 的条件在函数内复算（`!canCompose && a.packId`）并提前返回，不发 `set_agent`。验证：代码审查 + CI typecheck。
- [x] 1.3 不新增 locale key；确认 `chat.assistant.composeLocked` 在 zh-CN/en/ja/fr/es 均存在（已核 2026-12-02）。验证：`grep -rn composeLocked web/src/locales | wc -l` = 5。

## 2. 验证与上产

- [ ] 2.1 公共 CI（typecheck + design-lint + unit）绿。验证：CI run 链接写回本 change。
- [ ] 2.2 出片后用 ego 在真实会话验证：已有回合的会话打开「与谁对话」，pack 角色行禁用且原因可见；新建会话后同一行可选。验证：截图入本 change。
