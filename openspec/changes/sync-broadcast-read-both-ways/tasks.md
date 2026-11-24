# Tasks

## 1. 网关侧反向机器面

- [x] 1.1 `POST /api/zhiyu/notifications/read-by-broadcast`：共享密钥校验（与 im-bridge 同款）
- [x] 1.2 只清 `type === "broadcast"` 且 `payload.broadcastId` 相同的那条，返回 `changed`
- [x] 1.3 缺字段 400；无密钥 401

## 2. Cell 侧触发

- [x] 2.1 新模块 `server/notifications-sync.js`：一次带凭据的 POST，可注入 `fetchImpl`
- [x] 2.2 `POST /api/notifications/:id/read` 成功后 fire sync（先写库再读回 broadcast_id）
- [x] 2.3 网关→cell 的那条入站路由**不**回弹（避免两面成环）
- [x] 2.4 `broadcastSyncConfigured()`：未配置时整条同步不发（dev/desktop 的既有行为）

## 3. 测试

- [x] 3.1 sync client 4 条：带密钥与 body、邮箱归一化、非 2xx 抛错、未配置可跳过
- [x] 3.2 反向选择规则 3 条：命中广播、不碰 ambient 类型、不碰他人
- [x] 3.3 既有 81 条相关套件全绿

## 4. 真机验收

- [ ] 4.1 上产后在待办页把一条广播标为已读，检查智语那条转为已读
- [ ] 4.2 反向也验一次（智语读 → 待办页已读），确认两个方向都通
- [ ] 4.3 网关不可达时，cell 的读仍然立即成功（不回退）
