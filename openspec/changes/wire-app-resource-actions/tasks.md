# Tasks

## 1. file 行动作

- [ ] 1.1 `app/src/app/(tabs)/resources.tsx`：file 行点按弹自制动作 Modal（复用现有 preview sheet 的样式）。
- [ ] 1.2 动作项：回到来源会话（来源存活才启用，`switch_session` + 切到 chat tab）、重命名（输入）、删除（二次确认）。
- [ ] 1.3 动作走 core `renameResource` / `deleteResource`；成功后更新本地列表与总数，失败保留原行 + toast。

## 2. 拼装与判定

- [ ] 2.1 来源存活判定：`resource.sessionId && sessions.has(it)`（与 miniapp 同）。
- [ ] 2.2 删除二次确认；重命名空串拒绝。

## 3. 测试

- [ ] 3.1 `app/test/`：删除成功后列表移除 / 失败保留；重命名回写；回到会话判定（存活/不存活）。
- [ ] 3.2 负例：把动作端点换成本地假删，测试能红（断言走 core 端点）。

## 4. 验证链

- [ ] 4.1 `openspec validate wire-app-resource-actions --strict` 通过。
- [ ] 4.2 GitHub 公开仓：`app` typecheck + `test:unit` 绿；真机/模拟器 file 行可删可改名可回会话。
