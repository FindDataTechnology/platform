# Tasks

## 1. 存储与端点

- [x] 1.1 `gateway/packs.js` 新增 `pack_verification_runs` 表（append-only，含 pack/version/kind/passed/total/source/evidence_ref/ran_at）。
- [x] 1.2 registry 新增 `recordVerificationRun()` 与 `verificationRuns(packId,{limit})`。
- [x] 1.3 `gateway/packs-internal-routes.js` 新增服务凭据门内的 `POST /api/packs/internal/verifications` 与 `GET /api/packs/internal/verifications/:id`。
- [x] 1.4 更新路由清单 `scripts/test-packs-route-surface.mjs`（route-surface 测试 4/4 绿）。

## 2. 读入实绩

- [x] 2.1 市场 `/api/packs/:id/deeds` 读取最近验证结果并入 `deriveDeeds` 的 `benchRuns`；读取失败独立降级。
- [x] 2.2 无记录保持空态（`deriveDeeds` 既有行为）。

## 3. 探针与验收

- [x] 3.1 `scripts/probe-pack-verification.mjs`：写入一条真实记录并读回断言，四态退出。
- [x] 3.2 上产后在集群内跑探针：确认写入落库、市场 deeds 出现「确定性验证」实绩。
- [x] 3.3 负例：对无记录 pack 读 deeds，验证不出现「已验证」字样。

## 归档备注

- 3.2 已完成：facet 发到 `sha-04d35b1`（源 7efedb1c1 含本变更）后，在 facet pod 内探针 POST 201 / GET 200 通过；为使真实 pack 不被自测记录冒充「已验证」，随即删除该 probe 行，市场 deeds 复验只含 adoption、无 verification（诚实负例）。`deriveDeeds` 投影另由本地真实 registry 验证（2 条→两条验证实绩，空→0）。
