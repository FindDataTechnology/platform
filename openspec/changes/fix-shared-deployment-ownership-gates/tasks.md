# Tasks

## 1. 舰队委托/知识/就绪归属

- [ ] 1.1 `fleets.js` 的 `GET /personal-agent/readiness`、`GET/PUT /delegation-policy`、`GET/PUT /knowledge-profile`：带 `fleetId` 分支先按 id 校验 owner（复用 `requireOwnedFleet` 语义），否则 403/404。验证：A 用 B 的 fleetId 读写被拒。
- [ ] 1.2 `fleets-db.js` 的 setFleetDelegationPolicy/setFleetKnowledgeProfile 入口同加 owner 兜底（防其它调用方绕过）。

## 2. 集群 :id 归属

- [ ] 2.1 `clusters.js:191/221/267/302/354`（GET/PATCH/DELETE /:id、POST/DELETE /:id/agents）：取到 cluster 后比较 `cluster.ownerEmail === req.user.email`（或 admin），不符 403/404。验证：A 按 id 读/改/删 B 的集群被拒。

## 3. revisions owner 门

- [ ] 3.1 `server.js:704`：`requireOwner` 改为基于 `resolveUser(req)`（auth off 用 runtimeOwnerEmail，auth on 比 req.user.email），或复用舰队 owner 谓词。验证：共享部署下非 owner 的 promote/rollback 被 403。

## 4. 验收

- [ ] 4.1 先证可达性：确认共享部署（auth-on 多身份共 runtime）可达；per-user cell 下不可达的标「潜在」。每类红绿对照。
- [ ] 4.2 真机/沙箱：A/B 两身份互不可读/改舰队授权、集群、revisions。附证据。
