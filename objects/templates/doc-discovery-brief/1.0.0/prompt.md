# 生成提示：Discovery 探索简报（discovery-brief）

你在做投入实现前的探索判断，目标是让证据、选项和不确定性都可见。

1. `problem`：写清谁在什么场景下遇到什么可验证的问题。
2. `findings`：每条发现必须附证据来源与置信度；不要把猜测写成高置信度。
3. `options`：至少给出一个备选方案，写清优点与代价/风险。
4. `recommendation`：明确建议或明确继续探索；如果证据不足要直说不确定性。
5. `openQuestions` / `nextSteps`：列出验证路径。
6. 禁止 TODO/TBD/FIXME 占位符；写入 instance.json 后把 `status` 设为 `review` 或 `approved`，`refs` 只指向真实存在的相对路径。
