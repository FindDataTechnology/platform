# Tasks

## 1. 创建分享

- [ ] 1.1 `app/src/components/HistoryDrawer.tsx` 行尾加 ↗ 分享动作；点按 → `createShare(item.id)`。
- [ ] 1.2 成功后把 `url` 复制到剪贴板（`expo-clipboard`）+ toast；失败如实报错。

## 2. 管理分享

- [ ] 2.1 历史抽屉加「活跃分享」折叠组：`listShares()` 列出，每条带撤销（二次确认）。
- [ ] 2.2 `revokeShare(token)` 成功后从列表移除；失败保留 + toast。

## 3. 测试

- [ ] 3.1 `app/test/`：createShare 调对端点、revoke 后列表移除、失败不假成功。
- [ ] 3.2 负例：把分享动作改成不发请求，测试红。

## 4. 验证链

- [ ] 4.1 `openspec validate wire-app-session-sharing --strict` 通过。
- [ ] 4.2 GitHub 公开仓：`app` typecheck + `test:unit` 绿；真机/模拟器能从历史分享会话、能撤销。
