# Tasks — adopt-wanxing-copilot-in-paas

## 1. 万星侧：绑定与白名单

- [x] 1.1 绑定 `yizuo` → 壹座专家（verified: `GET /api/wanxing/v1/lines/yizuo/copilot` 返回 `state: ready`、agent「壹座专家」）
- [x] 1.2 来源白名单 + 匿名策略（verified: `origins:["https://paas-admin.finddatatech.cloud"]`、`anonymous:false` 已写入——匿名关是因为壹座是控制台内线，访客都有宿主身份；而宿主的 forward_auth 身份递不过去，所以实际路径是「万星 popup 登录」）

## 2. 壹座宿主接入

- [x] 2.1 挂 loader（verified: `web/index.html` 含 copilot.js + data-line=yizuo，构建产物 dist/index.html 计数 = 1；真机浮起待出片后验）
- [x] 2.2 context()（verified: `WanxingCopilotHost` 实现，`boardLineFromPath` 从 /boards/:line 取 line 塞 entity；tsc+build 通过；真机待出片后验）
- [x] 2.3 **不实现 identify()**（verified: 决议入 design D4——壹座是 forward_auth，浏览器无 ID token，与万星 identify 契约不兼容。改走万星自身登录升级：用户首次用副驾经万星 popup 登录一次，此后该浏览器免登录、拿完整访客额度而非匿名日额。这是明说的体验折中，不是遗漏）
- [x] 2.4 pushContext 跟随路由（verified: useEffect 依赖 path，路由变化时推；真机待出片后验）

## 3. CopilotDock 边界（不删）

- [x] 3.1 dock 逻辑零改动（verified: 只改了 FAB 与面板的定位 class（right→left），逻辑、presets 库、pack-context 均未动）
- [x] 3.2 dock e2e 回归（verified: e2e/copilot-dock.spec.js **1 failed / 6 passed**——对比基线 6 failed / 1 passed，本次改动让 5 条恢复通过，说明右下角遮挡确实在挡测试）
- [ ] 3.3 rejected switch retry 那条**基线即失败**（属既有缺陷，不在本刀范围；已记录，不假装通过）

## 4. 两个入口的视觉处置（需产品确认）

- [x] 4.1 D5 定为「错位」（verified: e2e 实证 iframe 盖死按钮，dock 移到左下后 dock 测试从 6 failed 变 1 failed；决定与证据写进 design D5）
- [x] 4.2 实施（verified: FAB `right-5`→`left-5`、面板 `right-0`→`left-0`，其余逻辑未动）
- [x] 4.3 不适用（选了错位而非降为菜单项；preset 切换入口位置不变，只是从左下）

## 5. 真机验收

- [ ] 5.1 干净状态（清 localStorage + 硬重载）后打开壹座，副驾浮起（verified: `iframe[data-wanxing-copilot]` 存在且 `src` 指向 embed 路由）
- [ ] 5.2 身份走万星登录升级（**不适用原「宿主 JWT」判据**——见 design D4：壹座 forward_auth 无 ID token。判据改为：首次使用提示登录万星，完成 popup 登录后拿完整访客额度）
- [ ] 5.3 看板页的 board line 送达 agent（verified: agent 的回复体现出它知道用户在看哪条线）
- [ ] 5.4 未登录时按绑定允许的层级工作（verified: 匿名可见或提示登录，不报错）
- [ ] 5.5 CopilotDock 的 preset 切换在本次改动后仍可用（verified: 同 3.2）

## 6. 出片与上线

- [ ] 6.1 镜像构建（verified: 快照里 `web/index.html` 含 `WanxingCopilot`、镜像内 dist 含同字符串——两层核对，上一刀在这里栽过）
- [ ] 6.2 滚 tag 并上线（verified: ArgoCD 同步后 pod 跑新 tag，`/api/ready` 200）
- [ ] 6.3 上线后先 curl 再开浏览器（verified: 先验健康端点，再看页面）
