# Tasks

> 本 change 是侦察与契约，不实施插件、不改部署。四件套由提案岗产出；以下为实现与侦察任务，
> 勾选只认真跑过的证据。每面插件/迁移各立独立 change，不塞进本单。

## 1. 台账与校验器

- [ ] 1.1 `docs/registry-retirement-ledger.md`：按 design D2 建六面台账（audit-ledger 试点、目录读面、a2a-discovery、quota 管理/执行分开、egress-auth、mcp-gateway），每面五字段（活体计数、消费方、等价物/零使用证明、状态、顺位）+ 事实出处；30+ 路由模块逐一带归属，未归属路由单列 — **verify**: 六面各一行、字段非空；30+ 路由无孤儿；`node scripts/check-registry-retirement.mjs` exit 0
- [ ] 1.2 `scripts/check-registry-retirement.mjs` + `test/registry-retirement.test.mjs`：纯逻辑校验（台账完整性、顺序约束、六项闸门、7 天新鲜度、audit 形态不计完成） — **verify**: `node --test test/registry-retirement.test.mjs`；五条负例（缺面/顺序倒置/闸门缺项/过期事实/audit 标完成）各自红
- [ ] 1.3 校验器接入文档闸（若仓内已有 docs 检查器则挂载；否则独立脚本） — **verify**: 真台账 exit 0；人为删一行 exit 1
- [ ] 1.4 把 F1-F4 的取证命令、观测窗口与采集时间补成可复跑记录（新 notes 文件，不改 `recon-facts-2026-12-11.md`） — **verify**: traffic 命令覆盖 registry + mcpgw 容器日志 24h 计数、consumer 命令覆盖 configmap/deploy 扫描；计数与 notes 的 3306/20/16/13/6/2/2/0 对得上（窗口漂移逐项记录差异）

## 2. 未知清零

- [ ] 2.1 egress-auth：定位 20 次/24h `POST /api/internal/egress-token` 的触发者、周期与调用链 — **verify**: 触发者与频率证据；若为外部调用，消费方补入台账
- [ ] 2.2 quota：审计内部定时/worker，并核对 `FD_WIRE_QUOTA_GATE` / `FD_WIRE_QUOTA_SERVERS` 的 inline 执行面 — **verify**: 定时清单 + 7 天计数 + 执行面开关快照；管理面/执行面分开判定
- [ ] 2.3 a2a：复核 federation 配置与入向引用，确认 0 peer / 0 location block 不是配置事故 — **verify**: 配置快照 + 7 天日志计数 + 外部 peer 清单（应为空）
- [ ] 2.4 目录读面：扫全 facet / agent-runner / 其他消费方对 `/api/agents`、`/api/skills`、`/api/virtual-servers`、`/agent/packs/*/intro-facet` 的引用 — **verify**: 消费方逐项有 owner 与迁移方式；未迁移数 = 0 才可进 Phase 1
- [ ] 2.5 令牌/凭据消费方：定位萬星 `AGENT_SERVING_REGISTRY_TOKEN`、6 个 `fd-*-line-token`、mcp.json `credentialRef: "registry"`（fd-erp-ledger-mcp）各命中哪条 API — **verify**: 每个 secret/ref 有命中面与迁移目标；无归属的挂 BLOCKED

## 3. 判定与收口

- [ ] 3.1 把 2.1-2.5 的结果写回台账与 design 的「实施注记」，落定各面判定（catalog 可切、a2a 零使用、quota 管理面零使用/执行面随迁、egress 插件或零使用、gateway 最后） — **verify**: 台账与 design 一致；校验器 exit 0
- [ ] 3.2 `openspec validate registry-retirement-recon --strict` — **verify**: `Change 'registry-retirement-recon' is valid`，exit 0

## Workflow follow-up

- 后续独立 change：catalog read cutover、a2a removal、quota management removal、egress-auth plugin、mcp-gateway plugin（含 MCP 调用审计）。
- 本单不归档；归档归主理人在合并波次处理（先备份 `openspec/specs`）。
