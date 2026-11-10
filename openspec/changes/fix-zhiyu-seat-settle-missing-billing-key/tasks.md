# Tasks — fix-zhiyu-seat-settle-missing-billing-key

> 本单当前阶段=记录与定性。修复方案需一次决策后再动手，故 2.x 保持未勾。

## 1. 取证与定性（已完成）

- [x] 1.1 抓取 404 的完整响应形态（`curl -i`，pod `platform-7db8449c78-zr7gf`）：
      `HTTP/1.1 404 Not Found` / `Content-Type: application/json; charset=utf-8` / `Content-Length: 30` /
      `ETag: W/"1e-8ouT8eCVcN2daXbYJt2Dcg5Z28I"` / body `{"error":"no such deployment"}`
- [x] 1.2 抓取同一端点的 200 对照（`wx-alpha`）：`Content-Length: 50` / body `{"settled":true,"duplicate":false,"amountUsd":0.1}`
- [x] 1.3 面量化：`intro-guide|intro-yizuo|intro-lex|intro-wire|intro-facet` 五席全 404；`wx-alpha`(v2, skills 非空)、`data-scout`(v1, skills 非空) 200
- [x] 1.4 根因到行：`facet` 的 `/app/gateway/packs-internal-routes.js:93` 由 `deploymentKeyForAgent()` 返回 null 触发；
      该函数（`/app/gateway/packs.js:1118`）查 **`deployment_keys`** 表而非 `deployments` —— intro 五席有部署行、无计费键行
- [x] 1.5 记下文案缺陷：404 body 说 `no such deployment`，但部署其实存在，缺的是计费键——错误文案掩盖真因

## 2. 方案（待决策）

- [ ] 2.1 决策（**等用户拍板，未拍板前不动 `deployment_keys`**）：①部署时补发计费键（回填 `deployment_keys` 五席）还是 ②结算侧区分"无计费键"并返回可识别的状态（如 409 + `{"error":"no billing key"}`）。判据：哪个能同时满足"历史不追溯、未来不漏账、运维一眼看懂"
- [ ] 2.2 若选①：写一条幂等的补键脚本（按 `deployments` 行生成 `deployment_keys`），先 dry-run 报数再 apply；验证：跑完后五席 host-settle 全 200 且 `duplicate:false`
- [ ] 2.3 若选②：改 `packs-internal-routes.js` 的 404 文案与状态码，并让 `zhiyu` 侧把"未计费"如实标注进回合结算记录（不只 console.warn）
- [ ] 2.4 无论选哪条：`gateway/zhiyu/agent-lane.js` 的 settle 失败 SHALL 可被运维面看见（计数或事件行），不能只有一行 warn

## 2.5 顺序（proposal「两条路线的影响面、回滚成本与先后顺序」一节已展开）

- [ ] 2.5 若两件都做：先 ②（把"裸答未计费"变成可见事实，否则补完五席下一个漏签仍静默）→ 用 ② 的输出重数真实缺键面 → 再 ①（dry-run → apply，可 `DELETE` 回滚）

## 3. 验证与收口

- [ ] 3.1 修复后真机复验：演示房问一句 → 作答 → 日志无 `settle failed`，且 `pack_host_settlements` 多一行 usage
- [ ] 3.2 `openspec validate fix-zhiyu-seat-settle-missing-billing-key --strict`；若 2.3 改了行为则补 `zhiyu-room` 的「计费与配额挂钩」delta

## 取证记录（2026-11-10）

| 项 | 值 |
|---|---|
| 平台镜像 | `sha-0ef03c7`（基线 `f2c66d444`） |
| 观察 pod | `platform-7db8449c78-zr7gf` |
| 触发回合 | 演示房 `zy_42ce690574b5423bd2` seq 112（产品向导作答后结算） |
| 平台侧日志 | `[zhiyu] settle failed for bTnrv2P_JhmCzqqXCF0GIA:intro-guide in zy_42ce690574b5423bd2 (seq 112): host-settle HTTP 404: {"error":"no such deployment"}` |
| facet 侧 | 成功结算会打 `[packs] host-settle <usage_id>: …`；404 的**不打日志**（只在响应里），所以只看 facet 日志会以为没有结算请求 |
