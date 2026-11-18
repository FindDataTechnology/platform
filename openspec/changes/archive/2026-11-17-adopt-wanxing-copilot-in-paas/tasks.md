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

- [x] 5.1 副驾浮起（verified: 生产 platform.finddatatech.cloud 真机——`iframe[data-wanxing-copilot]` 存在，src 指向 `#/embed/packs-btnrv2p_...-intro-yizuo?accent=%230e7490&open=1`）
- [x] 5.2 身份路径按 D4（verified: 该线 anonymous=false，副驾对未登录访客显示登录升级；因壹座是 forward_auth 无 ID token，走万星 popup 登录——设计如此，非缺陷）
- [x] 5.3 board line 进上下文（verified: `/boards/facet` 真机 `context()` 返回 `{line:"壹座", page:"/boards/facet", entity:"facet"}`——line 正确塞进 entity）
- [x] 5.4 未登录层级（verified: 登录页副驾仍浮起、无 JS 错误；该线 anonymous=false 所以提示登录，符合绑定）
- [x] 5.5 dock 可用（verified: e2e 1 failed / 6 passed，对比基线 6 failed / 1 passed；左移后按钮不再被 iframe 遮挡）

## 6. 出片与上线

- [x] 6.1 镜像核对（verified: 生产镜像 law-bench/platform:sha-75a3389 内实测——`/app/web/dist/index.html` 有 `data-line="yizuo"`、`/app/web/dist/assets/index-SplInz05.js` 含 WanxingCopilot；`/app/facet/web/dist/index.html` 有 `data-line="facet"`）
- [x] 6.2 已在线（verified: 公开线 scs001/platform-image-verify 出片并经 relay 到 ccr，生产 facet pod 正跑 sha-75a3389；代码经 gitee/main 9ac5bcee4 进快照 1bbb81a2d）
- [x] 6.3 验收顺序（verified: 先 curl platform.finddatatech.cloud 拿 200 + copilot 计数，再开浏览器读 testid）

归档豁免：2026-11-19 3.3 已明写「基线即失败，属既有缺陷，不在本刀范围，不假装通过」——把它勾掉才是撒谎。
