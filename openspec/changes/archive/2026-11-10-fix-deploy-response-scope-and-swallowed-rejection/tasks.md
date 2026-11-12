# Tasks — fix-deploy-response-scope-and-swallowed-rejection

## 1. 定位（从"5 条用例挂住"到一行 ReferenceError）

- [x] 1.1 确认是"挂住"不是"慢"
  - 实证：失败时长精确等于我给的上限（60s→60009ms、90s→90007ms），且报
    `Promise resolution is still pending but the event loop has already resolved`
- [x] 1.2 排除测试运行器
  - 实证：把同一条用例搬出 `node:test`（自写 shim + 裸 node）**同样挂住** ⇒ 与 test runner 无关
- [x] 1.3 排除服务端整体故障 / 传输层
  - 实证：同一台服务器上 `GET /api/packs/billing/me` 44ms 回 200，`POST` 到不存在的路由 9ms 回 404
- [x] 1.4 定位到"响应从未开始写"
  - 实证：钩 `res.writeHead/write/end` 后，部署请求一次都没触发；`res.on("finish")` 不触发；
    socket 仍 `writable=true / pending=0`
- [x] 1.5 定位到 handler 已走到 `res.json` 那一行，但异常被吞
  - 实证：临时给 `void withDeployLock(...)` 加 `catch` 打印后立刻现形：
    `ReferenceError: deploymentBindings is not defined at deployHandler (gateway/packs.js:2627:11)`

## 2. 修

- [x] 2.1 `let deploymentBindings = null;` 从 `try` 块内提到 `let out;` 旁（函数作用域），
      删掉内层声明
- [x] 2.2 路由不再吞拒绝：捕获后打印栈；响应未发出时回 `err.status` 或 502

## 3. 验

- [x] 3.1 `test-agent-serving.mjs` 修前 5 条挂死（整套 ~496s）→ 修后 **71/71 绿，12–13s，连跑 3 次**
- [x] 3.2 相邻部署套件 21/21 绿（bindings / secrets / descriptor / tenancy）
- [x] 3.3 pack 路由与 serving 相邻套件 22/22 绿
- [x] 3.4 `biome check gateway/packs.js` 无告警
