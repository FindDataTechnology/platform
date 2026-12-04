# Tasks

## 1. 默认/回退落到运行时

- [ ] 1.1 `server/routes/llm.js:302-303`：设默认后，若运行时 idle 走 `ctx.switchModelTo(target.id)`（真切子进程）；streaming 时不复用 `model_changed`，置 pending 或发 `default_model_changed` 专用事件。验证：设默认后下一次回合真跑新模型；streaming 时 chip 不谎报。
- [ ] 1.2 `server/llm-guard.js:306-307`：护栏 `fell_back` 同样 apply 到运行时（idle 切换；streaming 置 pending 到回合末生效）。验证：暗默认被判死后首个回合即走 fallback 模型。
- [ ] 1.3 事件语义：`current_model` 只报运行时 `session.model`；默认变更与运行时切换分开。验证：重连后 chip 与真实回合模型一致。

## 2. 验收

- [ ] 2.1 单测红绿对照：先写「设默认后回合仍跑旧模型」「护栏回退后仍跑暗车道」的失败用例，再修到绿。
- [ ] 2.2 先证前提可达：确认 `switchModelTo` 在 idle 可安全调用、streaming 有 pending 通道；若运行时切换有已知约束，先记录再改。
- [ ] 2.3 真机：设默认/触发回退后，真实回合的 usage.model 等于目标模型；附证据。
