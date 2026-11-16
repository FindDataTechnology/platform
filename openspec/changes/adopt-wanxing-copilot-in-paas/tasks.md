# Tasks — adopt-wanxing-copilot-in-paas

## 1. 万星侧：绑定与白名单

- [ ] 1.1 在万星控制台把 `yizuo` 线绑定到「壹座专家」（`packs-btnrv2p_jhmczqqxcf0gia-intro-yizuo`）（verified: `GET /api/wanxing/v1/lines/yizuo/copilot` 返回 `state: ready`）
- [ ] 1.2 为该 agent 配来源白名单（壹座站点域名）与匿名策略（按该线定位定）（verified: 白名单外的源嵌入时匿名被拒，白名单内通过）

## 2. 壹座宿主接入

- [ ] 2.1 `web/index.html` 挂 `copilot.js`（`data-line="yizuo"`），不带任何 postMessage 代码（verified: 页面出现 `iframe[data-wanxing-copilot]`）
- [ ] 2.2 实现 `context()`：`{line:"壹座", page: pathname+search}`，看板页额外带 board line 到 `entity`（verified: 在 `/boards/facet` 发起回合，首轮请求体的标记前缀里含 `facet`）
- [ ] 2.3 实现 `identify()` 返回 `loadSession()?.idToken`（verified: 登录态下 `[data-testid="wx-embed-tier"]` 显示「已登录」，回合 Authorization 是宿主 JWT）
- [ ] 2.4 实现 `pushContext()` 跟随 SPA 路由（React Router 变化时推）（verified: 从 `/boards/facet` 导航到其他页后上下文随之更新）

## 3. CopilotDock 边界（不删）

- [ ] 3.1 确认 `CopilotDock` 代码路径零改动（verified: `git diff` 显示该文件与其 presets 库未被修改）
- [ ] 3.2 回归：preset 注入与关闭后恢复仍按既有 spec 工作（verified: 从看板打开 dock、切换预设、关闭后恢复——三条既有场景全过）
- [ ] 3.3 回归：主对话回答中切换被拒时显示原因并提供重试，不自动循环（verified: 既有场景过）

## 4. 两个入口的视觉处置（需产品确认）

- [ ] 4.1 产品确认 D5 的三选一（把 dock 入口降为菜单项 / 错位 / 保持叠加）（verified: 决定落一行记录，说明选哪个与理由）
- [ ] 4.2 按确认结果实施（verified: 两个入口在页面上不重叠，用户可分辨）
- [ ] 4.3 若选「降为菜单项」：确认用户仍能到达 preset 切换（verified: 从菜单点开 dock 并切换预设成功）

## 5. 真机验收

- [ ] 5.1 干净状态（清 localStorage + 硬重载）后打开壹座，副驾浮起（verified: `iframe[data-wanxing-copilot]` 存在且 `src` 指向 embed 路由）
- [ ] 5.2 登录态下一轮对话，身份为本人（verified: tier 徽章「已登录」+ 回合 Authorization 是宿主 JWT）
- [ ] 5.3 看板页的 board line 送达 agent（verified: agent 的回复体现出它知道用户在看哪条线）
- [ ] 5.4 未登录时按绑定允许的层级工作（verified: 匿名可见或提示登录，不报错）
- [ ] 5.5 CopilotDock 的 preset 切换在本次改动后仍可用（verified: 同 3.2）

## 6. 出片与上线

- [ ] 6.1 镜像构建（verified: 快照里 `web/index.html` 含 `WanxingCopilot`、镜像内 dist 含同字符串——两层核对，上一刀在这里栽过）
- [ ] 6.2 滚 tag 并上线（verified: ArgoCD 同步后 pod 跑新 tag，`/api/ready` 200）
- [ ] 6.3 上线后先 curl 再开浏览器（verified: 先验健康端点，再看页面）
