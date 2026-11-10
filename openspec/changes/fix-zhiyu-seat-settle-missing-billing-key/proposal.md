# fix-zhiyu-seat-settle-missing-billing-key

## Why

智语席位能答，但**答完的账落不下去**。生产实测（2026-11-10 19:03，镜像 `sha-0ef03c7`）：

```
[zhiyu] settle failed for bTnrv2P_JhmCzqqXCF0GIA:intro-guide in zy_42ce690574b5423bd2 (seq 112):
        host-settle HTTP 404: {"error":"no such deployment"}
```

即：访客提问 → 产品向导正常作答（seq 112 落了 agent 行）→ 回合结束后结算被拒 404。**内容是通的，计费是断的。**

### 404 的真实形态（`curl -i` 原样抓取，pod `platform-7db8449c78-zr7gf`）

```
### 404 case: intro-guide
POST {PACKS_INTERNAL_BASE}/api/packs/internal/deployments/bTnrv2P_JhmCzqqXCF0GIA/intro-guide/host-settle
  -H "Content-Type: application/json"  -H "Authorization: Bearer <internal token>"
  -d '{"usage_id":"probe-headers-1","minutes":1}'

HTTP/1.1 404 Not Found
Content-Type: application/json; charset=utf-8
Content-Length: 30
ETag: W/"1e-8ouT8eCVcN2daXbYJt2Dcg5Z28I"
Date: Tue, 10 Nov 2026 11:16:43 GMT
Connection: keep-alive
Keep-Alive: timeout=5

{"error":"no such deployment"}
```

同一端点、同一凭据、同一请求体，对另一个部署行的对照（`wx-alpha`）：

```
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8
Content-Length: 50
ETag: W/"32-bRtZWlBNuP4Kq387P4+xzLN86/s"

{"settled":true,"duplicate":false,"amountUsd":0.1}
```

### 面有多大（同一时刻逐个打）

| 部署 | 版本 | skills | host-settle |
|---|---|---|---|
| `intro-guide` / `intro-yizuo` / `intro-lex` / `intro-wire` / `intro-facet` | v1 | `[]` | **404 ×5** |
| `wx-alpha` | v2 | `["wx-wizard-check"]` | 200 `$0.1` |
| `data-scout` | v1 | `["quick-look"]` | 200 `$0.1` |

### 根因（已定位到行）

404 出自 `facet` 的 `/app/gateway/packs-internal-routes.js:93`：

```js
const key = registry.deploymentKeyForAgent(
  decodeURIComponent(req.params.packId),
  decodeURIComponent(req.params.agentId),
  typeof req.body?.deployed_by === "string" && req.body.deployed_by ? req.body.deployed_by : null,
);
if (!key) return res.status(404).json({ error: "no such deployment" });
```

而 `deploymentKeyForAgent`（`/app/gateway/packs.js:1118`）查的是 **`deployment_keys`** 表，**不是 `deployments`**：

```js
deploymentKeyForAgent(packId, agentId, deployer = null) {
  if (deployer) {
    const mine = db.prepare(`SELECT * FROM deployment_keys WHERE pack_id = ? AND agent_id = ? AND deployer = ?`).get(packId, agentId, deployer);
    return mine ? { keyRef: mine.key_ref, keyValue: mine.key_value, deployer: mine.deployer } : null;
  }
  const rows = db.prepare(`SELECT * FROM deployment_keys WHERE pack_id = ? AND agent_id = ? ORDER BY created_at ASC`).all(packId, agentId);
  return rows.length ? { keyRef: rows[0].key_ref, keyValue: rows[0].key_value, deployer: rows[0].deployer } : null;
}
```

`intro-*` 五个部署**在 `deployments` 里齐全、在 `deployment_keys` 里没有行**（它们部署于 2026-10-30 前后，`deployedBy=aloadtree@gmail.com`，`skills=[]`），于是席位能路由（agentPath 有效）但结算找不到计费键。错误的**文案是误导性的**——"no such deployment" 掩盖了真正缺失的是计费键。

## What Changes

（本单先记录与定性。修复方案见任务，实施前需一次决策：是**补发计费键**还是**让结算对无键部署优雅降级**。）

- 记录：404/200 的完整响应形态、五个受影响部署、根因到行、以及"文案与事实不符"这一点。
- 待决策：①部署时未签发计费键的席位，补键（回填 `deployment_keys`）还是 ②结算侧识别"无计费键"并返回一个可区分的状态（如 409/404 但 body 明说 `no billing key`），让上层能如实标注"这条回合未计费"。
- 无论选哪条，`zhiyu` 侧 SHALL 在结算失败时**如实降级**：目前只 `console.warn`，房间与运维面都看不到"这条回答没计费"。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

（无——待方案定稿后再定是否动 spec。若最终选择"结算对无键部署降级并如实标注"，则需在 `zhiyu-room` 的「计费与配额挂钩」上补一条 delta；本单当前阶段只记录，不动契约。）

## Impact

- 受影响：演示房 `zy_42ce690574b5423bd2` 的四个 agent 席（+ `intro-facet` 一个未在席的部署）。它们**每一次作答都不计费**。
- 不在本单范围：费率、历史用量回填、其它包。
- 关联线索：本次发现源于 `clarify-zhiyu-guest-failure-copy` 的真机验证回合（访客提问 → 作答 → 结算 404）。
