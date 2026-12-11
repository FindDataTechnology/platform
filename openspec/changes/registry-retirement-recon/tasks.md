# Tasks

> 本 change 是侦察与契约，不实施插件、不改部署。四件套由提案岗产出；以下为实现与侦察任务，
> 勾选只认真跑过的证据。每面插件/迁移各立独立 change，不塞进本单。

## 1. 台账与校验器

- [x] 1.1 `docs/registry-retirement-ledger.md`：按 design D2 建六面台账（audit-ledger 试点、目录读面、a2a-discovery、quota 管理/执行分开、egress-auth、mcp-gateway），每面五字段（活体计数、消费方、等价物/零使用证明、状态、顺位）+ 事实出处；30+ 路由模块逐一带归属，未归属路由单列 — **verify**: 六面各一行、字段非空；30+ 路由无孤儿；`node scripts/check-registry-retirement.mjs` exit 0
  - **已完成（2026-12-11）**：`docs/registry-retirement-ledger.md` §0 事实 F1-F11（命令 + 窗口 + 采集时间）、§1 六面表（8 列：顺位/id/面/活体/消费方/等价物/状态/事实）、§3 六面闸门矩阵、§4 **35 个路由模块**逐一带归属（20 条归六面 + 15 条 §4.1 未归属，279 条路由）、§5 底座、§6 U1-U5 与 4 条口径冲突、§7 机器块。
  - 真跑：`node scripts/check-registry-retirement.mjs --now 2026-12-11` → `[scan] …: 6 faces, 20 routes, 10 facts`，**rc=0**。
  - 路由孤儿判据：`routes[].face` 不在六面 → `E_ROUTE_ORPHAN`；未归属必须进 `unattributed[]` 且带 reason（`test/registry-retirement.test.mjs` 两条用例各自覆盖）。
- [x] 1.2 `scripts/check-registry-retirement.mjs` + `test/registry-retirement.test.mjs`：纯逻辑校验（台账完整性、顺序约束、六项闸门、7 天新鲜度、audit 形态不计完成） — **verify**: `node --test test/registry-retirement.test.mjs`；五条负例（缺面/顺序倒置/闸门缺项/过期事实/audit 标完成）各自红
  - **已完成（2026-12-11）**：闸脚本 0/1/2 三态 + `[scan]` 自报 + `--self-test`（6 条内建断言全 ok），导出 `extractLedgerJson` / `parseFaceTable` / `validateLedger` / `checkLedgerText` / `buildFixture` 供测试直调。
  - 真跑：`node --test test/registry-retirement.test.mjs` → **tests 22 / pass 22 / fail 0**（438ms）。
  - 五条负例逐条红（各自独立断言，非一条合并）：缺面 → `E_FACE_MISSING` 且点名 `a2a_discovery`；顺序倒置 → `E_RANK_ORDER`；闸门缺项 → `E_GATE_MISSING`；过期事实（11-01 采）→ `E_STALE_FACT` 且点名事实 id；audit 标 `retired` → `E_AUDIT_NOT_EQUIVALENT`。
  - 红绿对照：把台账换成 `# empty` 后同一命令 **pass 4 / fail 18**；恢复后 **pass 22 / fail 0**。
- [x] 1.3 校验器接入文档闸（若仓内已有 docs 检查器则挂载；否则独立脚本） — **verify**: 真台账 exit 0；人为删一行 exit 1
  - **已完成（2026-12-11）**：采用**独立脚本 + unit 车道挂载**。仓内 docs 检查器（`scripts/test-docs-links.mjs`）与 CI 的 `gates` job 都在 `.github/workflows/ci.yml` 里逐条点名，改它属白名单外（见 BLOCKED-1）；而 `scripts/unit-shard.mjs` 的 `test/` 目录规则**自动收编**新 `test/*.test.mjs`（实测 `--list` 第 1539 行命中，落在 **shard 2/8**），CI 的 8 片 unit 每轮都会跑本闸的两条 CLI 断言（真台账 rc 0 / 删一行 rc 1）。
  - 真跑：`node scripts/check-registry-retirement.mjs --now 2026-12-11` → rc=0；`test/…test.mjs` 的 `CLI: deleting one ledger row exits 1` → rc=1 且 stdout 含 `E_TABLE_ROW_MISSING`（另有一条手工复跑：删 `| 2 | \`a2a_discovery\`` 行，`--ledger /tmp/...` 实跑 rc=1）。
- [x] 1.4 把 F1-F4 的取证命令、观测窗口与采集时间补成可复跑记录（新 notes 文件，不改 `recon-facts-2026-12-11.md`） — **verify**: traffic 命令覆盖 registry + mcpgw 容器日志 24h 计数、consumer 命令覆盖 configmap/deploy 扫描；计数与 notes 的 3306/20/16/13/6/2/2/0 对得上（窗口漂移逐项记录差异）
  - **已完成（2026-12-11）**：`openspec/changes/registry-retirement-recon/notes/evidence-commands-2026-12-11.md`（原 `recon-facts-2026-12-11.md` **未改**）。
  - mcpgw 24h：窗口 2026-12-10T23:23:39→2026-12-11T23:23:21 +08（满 24.0h，未截断），`POST /mcp` = **3252**，对 notes 3306 差 −54（−1.6%）。
  - registry 侧：`--since=24h` 实测只保留 **58 秒 / 432 行 / 127KB** → **24h 日志计数在该容器上不可得**（这是窗口事实，已写进记录），改用 `:9464/metrics` 进程计数器（28.4h）作交叉源；`egress-token` 20 vs 16278、`virtual-servers` 16 vs 11457、`agents` 13 vs 17450、`skills` 2 vs 679，差 3 个数量级 → 口径未统一，挂 §6-U1 交 2.1 定案。
  - consumer：`kubectl -n fd-prod … -o json` + jq 实跑，27 对象（14 Deployment + 2 CronJob + 11 ConfigMap）、去重 URL 26 条；notes「31 个部署」口径不可复现 → 挂 §6-U4。
  - 另附 F10/F11 两条新事实（registry 计数器、quota 执行面开关快照 `FD_WIRE_QUOTA_GATE=true` / 2 个 cell），供 2.1/2.2 直接用。

## 2. 未知清零

- [ ] 2.1 egress-auth：定位 20 次/24h `POST /api/internal/egress-token` 的触发者、周期与调用链 — **verify**: 触发者与频率证据；若为外部调用，消费方补入台账
- [ ] 2.2 quota：审计内部定时/worker，并核对 `FD_WIRE_QUOTA_GATE` / `FD_WIRE_QUOTA_SERVERS` 的 inline 执行面 — **verify**: 定时清单 + 7 天计数 + 执行面开关快照；管理面/执行面分开判定
- [ ] 2.3 a2a：复核 federation 配置与入向引用，确认 0 peer / 0 location block 不是配置事故 — **verify**: 配置快照 + 7 天日志计数 + 外部 peer 清单（应为空）
- [ ] 2.4 目录读面：扫全 facet / agent-runner / 其他消费方对 `/api/agents`、`/api/skills`、`/api/virtual-servers`、`/agent/packs/*/intro-facet` 的引用 — **verify**: 消费方逐项有 owner 与迁移方式；未迁移数 = 0 才可进 Phase 1
- [ ] 2.5 令牌/凭据消费方：定位萬星 `AGENT_SERVING_REGISTRY_TOKEN`、6 个 `fd-*-line-token`、mcp.json `credentialRef: "registry"`（fd-erp-ledger-mcp）各命中哪条 API — **verify**: 每个 secret/ref 有命中面与迁移目标；无归属的挂 BLOCKED

## 3. 判定与收口

- [ ] 3.1 把 2.1-2.5 的结果写回台账与 design 的「实施注记」，落定各面判定（catalog 可切、a2a 零使用、quota 管理面零使用/执行面随迁、egress 插件或零使用、gateway 最后） — **verify**: 台账与 design 一致；校验器 exit 0
- [ ] 3.2 `openspec validate registry-retirement-recon --strict` — **verify**: `Change 'registry-retirement-recon' is valid`，exit 0

## 阻塞（需调度岗 / 主理人裁，本岗不自行拍板）

- **BLOCKED-1（1.3 的 CI 直挂）**：把 `node scripts/check-registry-retirement.mjs` 加进 `.github/workflows/ci.yml` 的 `gates` job 要改该文件，本轮文件白名单不含 `.github/workflows/`。现状：以「独立脚本 + unit 车道自动收编（实测落在 shard 2/8）」达成 1.3 的 verify（真台账 rc 0 / 删一行 rc 1 都有真跑）。**解除条件**：白名单加 `.github/workflows/ci.yml`，在 `Domain access vocabulary gate` 后加一步
  `node scripts/check-registry-retirement.mjs --self-test && node scripts/check-registry-retirement.mjs`。
- **BLOCKED-2（事实口径冲突，非本岗可裁）**：台账 §6 记的三处冲突——egress-token 24h 20 vs 计数器 16278/28.4h；消费方「31 部署」vs 对象扫描 27；quota 名单文档 3 个 vs 线上 2 个。三项都要 2.1/2.2/2.4 实测定案；本轮只记录两个口径，未改 design 的 F 表、未挑一个当结论。

## Workflow follow-up

- 后续独立 change：catalog read cutover、a2a removal、quota management removal、egress-auth plugin、mcp-gateway plugin（含 MCP 调用审计）。
- 本单不归档；归档归主理人在合并波次处理（先备份 `openspec/specs`）。
