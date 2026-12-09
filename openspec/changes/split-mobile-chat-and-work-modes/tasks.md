# Tasks

> 顺序：本 change 只做手机侧（聊天模式直连 + 模式切换 + 工作模式入口契约）。工作模式的谦面 dispatch/push 是下一条 `facet-mobile-dispatch`，未落前工作模式入口按"前提未就绪"如实标注。

## 1. 聊天模式（直连）

- [ ] 1.1 新增 `app/src/lib/direct-llm.ts`：读 `expo-secure-store` 的 `sk-`，`POST <wanxing>/v1/chat/completions`；键只进请求头，不入日志（`x-api-key` 或 Bearer，按网关实测定）。
- [ ] 1.2 缺键/离线如实降级：无键→引导配置；离线→明说"该模式需要网络"（无内置模型）。
- [ ] 1.3 单轮对话屏（本地直连），不依赖配对/WS；可存最近 N 轮本地历史（可选）。

## 2. 模式切换与默认态

- [ ] 2.1 `(tabs)/_layout.tsx`：改 `if (!paired) return <Redirect href="/pair" />`——默认进聊天模式；配对只在进入工作模式/连接自有实例时触发。
- [ ] 2.2 「聊天 / 工作」模式切换 UI；聊天为默认态；当前模式与执行位置可见。
- [ ] 2.3 工作模式入口：调用谦面 dispatch 的客户端（协议桩），未就绪时如实标注"派活需先连接团队控制面"。

## 3. 密钥管理

- [ ] 3.1 `sk-` 存入 `expo-secure-store`；校验 sk-（非 wgk-，不互换）；提供配置入口与撤销说明。

## 4. 测试

- [ ] 4.1 `app/test/`：聊天模式直连调对端点、缺键/离线降级如实、模式不被冒充（聊天不建派活、工作不本地单轮）。
- [ ] 4.2 负例：把 sk- 塞进日志或把 wgk- 当 sk- 用，测试红。

## 5. 与下一条 change 的衔接

- [ ] 5.1 工作模式客户端调用的契约（dispatch 端点形状、回执/待批来源）写进本 change 的 spec，作为 `facet-mobile-dispatch` 的输入。
- [ ] 5.2 在 `facet-mobile-dispatch` 建立前，工作模式入口不声称"可用"，只呈现前提与引导。

## 6. 验证链

- [ ] 6.1 `openspec validate split-mobile-chat-and-work-modes --strict` 通过。
- [ ] 6.2 GitHub 公开仓：`app` typecheck + `test:unit` 绿；真机/模拟器：未配对首屏可聊天、模式切换正确、工作模式未就绪如实。
