# Tasks

## 1. Cell 侧端点

- [x] 1.1 `POST /api/notifications/read-by-broadcast`：按 `(broadcastId, recipient)` 标记已读，返回 `changed`
- [x] 1.2 重复调用是 no-op（返回 changed:0），不是错误
- [x] 1.3 缺字段按名字 400；表不存在时返回 changed:0（迁移前的 cell 不算错）
- [x] 1.4 `server/auth.js` 登记 `broadcast-sync@internal` 桥（channel-only）

## 2. 网关侧触发

- [x] 2.1 `store.notificationMarkRead` 返回被清的行（含 payload），并带 `read_at IS NULL` 条件
- [x] 2.2 `/api/zhiyu/notifications/:nid/read` 在 `type === "broadcast"` 且 payload 有 `broadcastId` 时触发同步
- [x] 2.3 `onBroadcastRead` 作为可选注入（未注入时静默跳过，保持无 cell 部署的既有行为）
- [x] 2.4 `gateway/index.js` 注入实现：`registry.ensure` + 共享密钥头 + 5s 超时
- [x] 2.5 fire-and-forget：失败只记日志，不回退用户已完成的读

## 3. 测试

- [x] 3.1 cell 端点 4 条：正常标记、不碰他人、重复 no-op、缺字段 400
- [x] 3.2 存储层 3 条：返回被清行、第二次返回 null、ambient 类型无 broadcastId
- [x] 3.3 既有 74 条相关套件全绿

## 4. 真机验收

- [ ] 4.1 上产后在智语读一条广播，检查 cell 那条同步为 read
- [ ] 4.2 验证智语侧读取响应未被同步拖慢（cell 停着时也应立即返回）

## 未完成（本轮明确不做）

- [ ] 反向同步：在 cell 待办页读完广播，智语那条仍为未读。原因是 cell 没有通往网关的同步触发点；且智语面板的 sweep 会豁免广播，所以这条裂缝会持续存在。需先定产品语义（智语那条「已读」该由谁定义）。
