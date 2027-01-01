# Tasks

> 状态口径：`[x]` = 已实现且有可执行证据（单测或真账本演练）；`[ ]` = 未做。
> 证据入口：`node --test test/ops-service.test.mjs`（10 条）、`node scripts/ops-e2e.mjs`（真 PG + 真代理进程，13 步）。

## 0. 生态对齐（借形状不装服务）

- [ ] 0.1 采集面按 **osquery 表语义**对齐并出映射表（`processes` → 关键进程与命令行、`listening_ports` → 监听端口、`volumes`/磁盘 → 容量与健康、`services` → 服务状态、`logged_in_users`、已装组件清单），同时列明**不采集**项（环境变量、凭据/钥匙串、用户文档）。
- [ ] 0.2 k8s 侧节点问题沿用 **node-problem-detector** 语义：永久问题 → condition 类事件、临时问题 → event 类事件，两种都进同一账本（`kind` 命名对齐，便于同一 `nodeId` 维度回放）。
- [ ] 0.3 运维岗 rubric：按 **AIOpsLab** 四类任务（检测 / 定位 / 根因 / 缓解）各给 1–2 条可判定的场景，用真机小规模注入（停一个服务、塞满磁盘、断网、额度耗尽）跑一轮，结果落成可重复脚本。
- [ ] 0.4 事件 schema 预留 L5 消费能力：每条事件必须带 `kind` / `subject`（进程、服务、组件、凭据）/ `severity`，使"非 LLM detector + playbook"后续可直接消费，不必改账本。
- [x] 0.5 不装清单：把被评估且**不部署**的项目与理由写进 `docs/ops-capability-architecture.md`（HolmesGPT / K8sGPT operator / kagent / Fleet / StackStorm / Temporal / Ansible）。

## 1. 机器身份与凭据

- [x] 1.1 `lib/node-identity.js`：`issueJoinToken(nodeId, scopes, ttl)` 一次性 join token（用完即废）+ 首次登记并签 24h 凭据；私钥由机器本地生成，平台只存公钥、凭据序列、指纹、scope、status。
      实现形态：JWT-SVID 形态的 Ed25519 短凭据（`lib/ops-service.js#enroll` + `issueCredential`），协议面与 SPIFFE 对齐。
- [x] 1.2 验证入口：`lib/ops-service.js#authenticate`（验凭据链/验序列/时间窗 ±120s/nonce 去重/scope 匹配）+ `lib/node-identity.js#verifyProof`（持有者证明绑定 method/path/bodyHash/ts/nonce）。
- [x] 1.3 轮换与撤销：`rotate`（到期前自动，序列比对使旧凭据立即失效）、`revoke`（撤登记即生效，不缓存）；两者都写 `credential.*` 事件。
- [x] 1.4 负例单测：撤登记后上报 403；重放 nonce 401；过期凭据 401；挪用凭据（无对应私钥）PROOF_INVALID；篡改请求体 PROOF_INVALID；轮换后旧凭据 CREDENTIAL_SUPERSEDED；账本被改写 CHAIN_TAMPERED。

## 2. 事件账本

- [x] 2.1 `lib/node-events.js` + 建表：`node_events(node_id, at, kind, subject, severity, payload, prev_hash, hash)`，主键 `(node_id, at)`，append-only（无 update/delete 路径），`kind` 白名单 + `severity` 白名单，哈希链。
- [x] 2.2 写入入口：代理上报经签名通道写入；平台侧 `credential.*` 事件进同一账本（同一 `nodeId` 维度），`action.*` 已预留 kind。
- [x] 2.3 回放读：`replay(nodeId, since, until, kinds, limit)` 按时间正序；早于保留窗口返回 `outsideWindow:true` 且读面给出"看不见≠无事发生"，不返回空数组冒充无事。
- [ ] 2.4 心跳与事件的缺口对账：`ops.nodes` 已把 `work_nodes` 与身份/事件并集，但还没自动生成 `heartbeat.gap` 事件（按上次上报差值补写）。

## 3. 节点代理

- [x] 3.1 出站上报（`scripts/ops-agent.mjs#once/loop`）：不监听端口、只出站；到期前自动轮换。
- [x] 3.2 采集面：心跳（load/mem/uptime）、`volumes`（`df` 磁盘压力）、`services`（facet-service / postgres 是否在跑）；首行自述"不采环境变量/凭据/用户文档"。
- [ ] 3.3 双端跑通：macOS 已跑通（本机真机）；**Windows 三台未跑**（`win-xinru2` 等静默 12h，需机器上线后部署）。
- [ ] 3.4 代理自愈：断线退避、事件本地缓冲后补传、重复上报去重（目前仅服务端按 `(node_id, at)` 与 nonce 去重）。
- [ ] 3.5 `action.poll`（拉指令执行）——属 5.x，与受控动作一起做。

## 4. 运维能力（读面）

- [x] 4.1 `lib/ops-service.js`：`ops.nodes`（心跳 + 最近事件 + evidenceGap）、`ops.nodeEvents`、`ops.identities`、`ops.verdict`，统一 read envelope（`ok:false` / `empty:true` / data）。
- [x] 4.2 `ops.verdict`：`ok/degraded/incident/unknown` + `items[{id,level,evidence,action}]`；账本不可读判 `unknown`，不画成 ok。
- [x] 4.3 `server/routes/ops.js`：`ops.join`/`ops.act`（写面）与 `ops.view`（读面）分离，未接线 fail-closed 503；`scripts/ops-cli.mjs` 供 agent/人直接读真账本。
- [ ] 4.4 接进平台 ability op 面（`facet/index.js` 的 `registerAbilityOpsRoutes`）与 MCP 只读工具，使会话可直接调 `tide-ops-capability/ops.*`。

## 5. 受控动作

- [ ] 5.1 动作注册表（`runDiagnostic` / `installComponent` / `restartService`）+ 白名单外拒绝。
- [ ] 5.2 审批门复用平台 action gate。
- [ ] 5.3 幂等（`actionId`）+ 回执（`accepted → result|failed`）+ 超时 `expired`。
- [ ] 5.4 先只开 `runDiagnostic`，跑通后再开 `installComponent`（装采集组件）与 `restartService`。
- [ ] 5.5 负例：未审批不下发、未回执标 `expired`、失败事件含退出码不吞错。

## 6. 退役旧面

- [ ] 6.1 移除 `fd-infra-deploy/all-services/prod/ops-console.yaml`（Deployment/Service/NodePort/ConfigMap/SA/ClusterRole/Secret）。
- [ ] 6.2 `tools/host/edge/Caddyfile` 删 `paas-admin` 站点；`PORTS.md`、`check_edge_upstreams.py` 同步。
- [ ] 6.3 `paas-admin` 不再解析；旧书签如实 404（不 302）。
- [ ] 6.4 `docs/` 一页「运维入口改为会话」。

## 7. 判据（真机、真账本）

- [x] 7.1 归因判据：凭据带 `sub/cnf/jti`，上报可追到 nodeId + 持有者指纹；撤登记后下一次上报立即 403（`ops-e2e` 实测）。
- [x] 7.2 回放判据：`mac-ops-e2e` 全链路事件可回放（`identity.enroll → heartbeat → disk.pressure → service.state ×2 → credential.revoke`），哈希链 6 条全通。
- [ ] 7.2b 对**真静默机器**（`win-xinru2`，静默 12.9h）回放其真实经历——需先在 Windows 侧部署代理。
- [ ] 7.3 无网页判据：全仓 + 部署仓扫描无运维读面公网路由；域名不解析。
- [ ] 7.4 动作判据：`runDiagnostic` 全链路留痕（随 5.x）。
- [ ] 7.5 会话判据：运维岗在会话里答"为什么掉线/最近装了什么"并与账本逐条一致（需 4.4 接线）。

## 8. 收尾

- [ ] 8.1 仓库内不存在第二处自建登录实现（随 6.x 退役）。
- [x] 8.2 经验回写：`experience/ops-capability-not-dashboard-identity-ledger.md` 已写入并 `sync` + `verify`（209/209 在永忆与知库可读回，`staleHash:[]`）。
- [x] 8.3 蓝图与验证登记（Tide 可追溯）：`product-blueprints/ops.yaml` v22 承载 4 条 story（`us-machine-identity-per-host` / `us-node-events-replayable` / `us-ops-agent-answers-without-web` / `us-controlled-component-install`（draft）），每条 `links.changes` 指回本 change；`acceptance.yaml` 声明 10 个场景，判据体是可跑的 `node --test`；`verification/bindings/ops.yaml` 4 条绑定（evidenceMode: real）。`check-product-blueprint changes` 对本 change 零报错、`--strict` 通过、`check-verifiability` OK。
