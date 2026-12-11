# Tasks

> 生成投影：本文件从 `tasks.yaml` 与台账状态回填，不手改。派发以 `tasks.yaml` 为唯一输入。

## 1. 实施

- [ ] 1.1 `tide admit` 子命令（读台账 → mergeGateFor → 输出 verdict/missing；--json；事件留痕）
- [ ] 1.2 `tide-merge` 技能补「合并前先跑 tide admit」段 + 包版本 bump

## 2. 审核

- [ ] 2.1 审核岗按 change 的 Scenarios 对拍 1.1/1.2 的 diff，verdict 进台账

## 3. 验证

- [ ] 3.1 验证岗对 pass 的审核产出真实证据（命令行复跑 + 退出码）
