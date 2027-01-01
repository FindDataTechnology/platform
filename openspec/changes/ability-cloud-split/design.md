# Design: ability-cloud-split

## 0. 一句话

能力（ability 规范层）不是一个 Pod 里的文件，而是一份可版本化的 `ability/1` 清单；镜像、进程、warm 池都是可再生的实现层产物。本 change 把浏览器控制从「平台镜像里的一坨组件」升成 `ability/1` 能力，把 platform 镜像的 70% 烘烤层拆出去，并把 harness 从「常驻槽位」改成「声明式制品 + 按会话 ACP 拉起 + 用完销毁」。

## 1. 分层与边界

| 层 | 是什么 | 例子 | 谁来改 | 变更频率 |
|---|---|---|---|---|
| 规范层 | `ability/1` 清单：id/version/contract/ops/permissions/providers | `abilities/browser-control/ability.json` | 能力作者，走注册表版本 | 低（要兼容性声明） |
| 实现层 | provider / runtime / 镜像 | `facet/browser-domain/providers/steel.js`、`docker/tool-browser.Dockerfile`、`docker/harness-runtime.Dockerfile` | 工程，可再生产 | 高（可随时重建） |
| 控制面 | 薄网关：会话路由、鉴权、审计 | `gateway/index.js`、`server/` | 平台 | 中 |
| 调度层 | 会话租约、warm 池（可缩到 0）、按需拉起 | `agent-runner/session-plane/*` | 调度 | 中 |

约束（硬）：

- 控制面镜像（`platform-api`，预算 350MB）**不得**包含 Chromium/Playwright、`/opt/harness-acp*`、`/opt/dsh`。
- `ability/1` 的 `providers` 列举必须与 `facet/browser-domain/providers/` 的真实文件一一对应（测试红绿判）。
- harness 不以「每个 harness 常驻一个槽位」为默认形态；warm 池是缓存，不是常驻占位。

## 2. 为什么不是「每个 ability 一个镜像」

- 已有 66 个 Deployment；cheap-8 磁盘 30G 已用 24G，出网 ~1.2MB/s。按 ability 数量铺镜像是把 66 变成 200+ 条拉取任务。
- 能力的**可组合单位是清单，不是容器**：同一份 `browser-control` 清单可以绑 `steel`（集群内自托管）或 `cdp`（本机 Chrome），换 provider 不改契约。
- 镜像按**运行时种类**拆（browser 运行时一份、每 harness 一份、控制面一份），不是按 ability 拆；这是 Docker multi-stage / distroless 与 Cloud Run / AgentCore Runtime 的既有做法。

## 3. browser-control 的 op 集合

来自 `facet/browser-domain/broker.js` 的既有两种调用形态 + owner context（不改运行时语义，只是把它们写成能力契约）：

| op | 输入 | 输出 | 既有位置 |
|---|---|---|---|
| `judge` | steps[]、provider?、runId? | `{status: pass\|fail\|unknown, evidence}` | `broker.run` / `POST /api/browser/run` |
| `lease` | provider? | `{sessionId, cdpEndpoint}`（release 归还） | `broker.acquire` / `POST /api/browser/acquire` |
| `context` | owner | 该 owner 的登录态（按 owner 隔离、加密持久化） | `context-store.js` |

诚实性（broker 既有纪律，写进 contract.boundary）：provider 能力不匹配如实失败、`unknown` 不改成 `pass`、不换 provider 假成功。

## 4. 取舍与反例

- **取舍 A：本轮只在 `abilities/browser-control/` 落清单与测试，不动 `facet/browser-domain/*`。** 线上能力目录 73 条 → 74 条的发布走 `facet ability publish`（需线上注册表），本轮不做，宁可不宣称「线上已可解析」。
- **取舍 B：`us-wxr-exec-plane-decouple` 只改措辞与增新故事，不删 A1–A6 判据。** A1（同一 ACP 进程挂 ability digest A/B，pid 不变）是一个已验证能力，保留；新故事只是把「常驻槽位」从**默认形态**降为可选的缓存策略。
- **anti_goals**（做错即判失败）：
  1. 把 browser-control 写成 `skills[]` 里的一段提示词而不是带 op 的能力契约。
  2. 在 platform 镜像里保留 `/opt/browser-mcp` 却宣称已拆薄。
  3. 引入「每个 harness 一个 Deployment」的常驻占位。
  4. 删掉 `image-budgets.json` 的 `enforced:false` 改成 true 却不跑 CI 实测（假绿）。
- **回滚**：本 change 的文件全是新增或文档（abilities/browser-control/ + 蓝图 + openspec），`git revert` 不留运行时副作用；后续 Dockerfile 拆薄单独提交，回滚以镜像 tag 回指 `sha-38eb4f8`。

## 5. 与 benchmark.frontier 的对比

- **frontier**：能力目录（MCP registry / Apps SDK）只放契约与授权；运行时按会话拉起（Cloud Run / AgentCore Runtime / Lambda）；镜像走 distroless 多阶段拆薄，浏览器是独立镜像/服务。
- **为什么本设计能领先**：同一份 `ability/1` 清单同时驱动「注册表版本 + 挂载快照 + 宿主代挂 + 计量」；harness 和 ability 用同一层纪律分开「制品 / 实例 / 缓存」，换 harness 不换平台。
- **为什么不做更简单的（把浏览器留在 platform 镜像）**：1196MB 压缩体积在 1.2MB/s 节点上要 13 分钟；且能力升级要重发平台整包，违背「云托管比本地更划算」的成本前提。

## 6. 验证

- `node --test abilities/browser-control.test.mjs`（新）
- `node --test abilities/paradigm-abilities.test.mjs abilities/domain-ability-kits.test.mjs`（回归）
- `node scripts/domain-pattern-transition.mjs validate-abilities`（能力组合校验）
- `node scripts/check-product-blueprint.mjs --strict`（蓝图闸）
- `node scripts/check-story-acceptance-decl.mjs ability-cloud-split`（声明闸）
- `openspec validate --strict ability-cloud-split`
