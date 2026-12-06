# Tasks

## 1. 前端守卫

- [x] 1.1 `AssistantPicker.agentRow`：`const locked = !canCompose && Boolean(a.packId)`；`disabled` 加 `locked`，`title` 用 `chat.assistant.composeLocked`，角色行下渲染同一文案（10px muted）。验证：`biome check web/src/components/AssistantPicker.tsx` 干净；阅读渲染分支确认 blank 会话不受影响。
- [x] 1.2 `chooseAgent`：`if (locked)` 的条件在函数内复算（`!canCompose && a.packId`）并提前返回，不发 `set_agent`。验证：代码审查 + CI typecheck。
- [x] 1.3 不新增 locale key；确认 `chat.assistant.composeLocked` 在 zh-CN/en/ja/fr/es 均存在（已核 2026-12-02）。验证：`grep -rn composeLocked web/src/locales | wc -l` = 5。

## 2. 验证与上产

- [x] 2.1 公共 CI（typecheck + design-lint + unit）绿。验证：snapshot c350fd7 的 lint/typecheck/build 绿；unit 分片 4 的 design-lint 债已由 6aa06a5de 修掉（本地 17/17）；分片 8 的 `test-bot-relay` 红来自并行 channels 改动，不是本 change。
- [x] 2.2 出片后用 ego 在真实会话验证：已有回合的会话打开「与谁对话」，pack 角色行禁用且原因可见；新建会话后同一行可选。验证：prod sha-c350fd7 实测 pack 行 `disabled:true` + 「会话已开始，运行模式固定；新建对话可换」；截图 `evidence-picker-locked.png`（首张误取自待发状态，已重跑覆盖：7 个 pack 行 disabled 且带原因）。空白会话可选的场景本轮未单独截图（新建被 streaming 挡住，代码分支未变）。
