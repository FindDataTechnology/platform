# Tasks

## 1. 机器身份与凭据

- [ ] 1.1 `lib/node-identity.js`：`issueNodeIdentity(nodeId, scopes)` 生成 Ed25519 密钥对，**私钥只随响应返回一次**（由机器落盘 0600），平台存 `publicKeySpki`、`fingerprint`、`scopes`、`status`、`createdAt`。
- [ ] 1.2 验签：`verifyNodeRequest({nodeId, method, path, bodyHash, ts, nonce, signature})`——时间窗（±120s）+ nonce 去重 + scope 匹配，任一不符拒绝并留事件。
- [ ] 1.3 轮换与撤销：`rotateNodeIdentity`（新公钥登记、旧指纹宽限期后作废）、`revokeNodeIdentity`（立即失效，不依赖缓存）；两者都写 `credential.*` 事件。
- [ ] 1.4 负例单测：旧指纹撤销后下一请求 401；重放 nonce 401；超出 scope 的请求 403；私钥不出现在任何服务端响应或日志里（用日志断言扫描）。

## 2. 事件账本

- [ ] 2.1 `lib/node-events.js` + 迁移：建 `fleet.node_events(node_id, at, kind, payload jsonb)`，主键/索引 `(node_id, at)`，append-only（无 update/delete 路径，清理只按保留窗口 drop 分区或批量删）。
- [ ] 2.2 写入入口：代理上报经签名通道写入；平台侧动作产生的 `action.*` 事件也进同一账本（同一 `node_id` 维度，便于一次回放看全）。
- [ ] 2.3 回放读：`ops.nodeEvents(nodeId, since, until, kinds[])` 返回按时间正序的事件与分页游标；超出保留窗口时明确返回 "窗口外"，不返回空数组冒充"无事发生"。
- [ ] 2.4 与 `fleet.work_nodes` 的对账：任一节点若有 `heartbeat.gap` 事件，则 `ops.nodes` 的该节点必须同时呈现"静默时长 + 最近事件"，两者不一致即判据失败。

## 3. 节点代理（代理侧）

- [ ] 3.1 复用现有出站通道（`fleet.work_nodes` 心跳路径）扩两条报文：`event.report`（批量、带签名）与 `action.poll`（拉指令）。
- [ ] 3.2 采集面：本机状态、服务列表与状态、端口、磁盘、日志尾部（限行数与字节）；明确**不采集**环境变量、凭据文件、用户目录内容，并在日志里声明采集面。
- [ ] 3.3 Windows 与 macOS 两端各跑通一次：`win-xinru2`（Windows）与 `mac-steward-duty`（macOS）上报至少 `agent.start` / `service.state` / `disk.pressure` 三类事件，服务端可回放。
- [ ] 3.4 代理自愈：断线重连退避、事件本地缓冲（有上限）后补传、重复上报由 `(node_id, at, kind, hash)` 去重。

## 4. 运维能力（读面）

- [ ] 4.1 `lib/ops-ops.js`：`ops.nodes`（含在线时长、最近事件摘要）、`ops.workNodes`（账本心跳）、`ops.nodeEvents`、`ops.verdict`，统一 read envelope——源不可读 `ok:false`，可读零行 `empty:true`，**失败不画 0**。
- [ ] 4.2 `ops.verdict`：红/黄/绿/unknown + `items[{id, level, evidence, action}]`；`unknown` 用于"看不到"的情形（事件缺失、账本不可读），不得降级为 `ok`。
- [ ] 4.3 `server/routes/ops.js`：会话鉴权 + `ops.view` + 审计（谁、何时、读了哪个 op）；不新开匿名读面，不经 Caddy 暴露。
- [ ] 4.4 MCP 投影：同一能力投影为只读工具，`tools/list` 不含写工具；写工具走 5.x 的审批通道单独暴露。

## 5. 受控动作

- [ ] 5.1 动作注册表：`runDiagnostic` / `installComponent` / `restartService` 三条白名单，各自声明请求参数 schema、需要的 scope（`action`）、超时与回滚语义；未登记动作名一律拒绝并写 `action.request(denied)`。
- [ ] 5.2 审批门：复用平台 action gate；请求 → 审批 → 下发；无审批不得下发（负例：绕过审批直接调下发接口必须 403）。
- [ ] 5.3 幂等与回执：`actionId` 去重、`accepted → result|failed` 回执、超时标 `expired`；同一 `actionId` 重复提交返回同一回执。
- [ ] 5.4 首次只开 `runDiagnostic`（只读诊断包），跑通后再开 `installComponent` 与 `restartService`；每次动作与其结果各写一条事件。
- [ ] 5.5 负例：对未授权机器下发动作 → 拒绝；代理未回执 → `expired` 且 `ops.verdict` 记可见项；动作失败 → 事件含退出码与摘要，不吞错。

## 6. 退役旧面

- [ ] 6.1 `fd-infra-deploy/all-services/prod/ops-console.yaml` 整体移除（Deployment/Service/NodePort/ConfigMap/SA/Role/ClusterRole/Secret 引用一并清）。
- [ ] 6.2 `tools/host/edge/Caddyfile` 删 `paas-admin` 站点块；`PORTS.md`、`edge/`、`check_edge_upstreams.py` 同步去掉该域名与 31890 端口。
- [ ] 6.3 DNS/证书：`paas-admin` 不再解析到任何服务；旧书签 404（**不 302**）。
- [ ] 6.4 文档：`docs/` 一页「运维入口改为会话」——说明为什么没有网页、如何问运维岗、能问什么（在线、经历、动作）、以及动作需要审批。

## 7. 判据（真机、真账本）

- [ ] 7.1 归因判据：任取一台机器的一次上报，仅凭事件与账本能指出 `nodeId`、签名指纹、时间；撤销该指纹后下一次上报立即失败。
- [ ] 7.2 回放判据：对 `win-xinru2`（此前静默 12h）执行一次 `ops.nodeEvents` 回放，事件与其后真实动作逐条对齐（时间、kind、结果），无编造事件。
- [ ] 7.3 无网页判据：全仓 + 部署仓扫描，不存在服务运维读数的公网路由；`paas-admin` 域名不解析；Caddy 无该站点。
- [ ] 7.4 动作判据：`runDiagnostic` 从请求到回执全链路留痕（request → approved → accepted → result），耗时与产物路径可查；重复 `actionId` 不重复执行。
- [ ] 7.5 会话判据：运维岗在会话里问「win-xinru3 为什么掉线 / 最近装了什么」，答案与 `ops.nodeEvents` 逐条一致；答不出时如实说"窗口内无事件"，不臆测。

## 8. 收尾

- [ ] 8.1 仓库内不存在第二处自建登录实现（自建 OIDC/HMAC session/长期 bearer）。
- [ ] 8.2 经验回写：把「看板形态的越界 + 机器身份/事件账本/受控动作」的迁移与踩坑写进 `experience/`，按团队约定 sync + verify。
