# Tasks: ability-hosting

> 顺序按 v3 蓝图：先门与账（浅），再能力面（厚）。P0 不改任何运行语义。

## 1. P0 契约与闸门（纯 facet 侧，可本地跑）

- [x] 1.1 `ability-host-profile/1` 纯解析与校验（`packages/facet-kernel/src/ability-host-profile.js`）：字段集合封闭，未知键拒绝；缺省语义明确为"不支持"
- [x] 1.2 `parity/1` 报告 schema 与判定器：语义项（digest / contract / toolSurface / promptSegment / scenarioStructure）任一不等 → `blocked`；质量项进 `enhancement[]`
- [x] 1.3 两个 stub 宿主（`local-cell` / `wanxing-pool`）跑同一 bundle 的 conformance 夹具，作为闸门自检金样（已由 `scripts/ability-hosting-demo.mjs` 承担：同一 mount 双宿主 + `--drift` 负例）
- [x] 1.4 部署戳携带 `kernelVersion`，与制品声明不符即拒跑（`ability_kernel_mismatch`）
- [x] 1.5 负例（demo `--drift` 覆盖工具面；`verifyDeployStamp` 覆盖 kernel 升版与错宿主）：改一个 `allowTools` → 闸门红并点名；升 kernel 版本 → `ability_kernel_mismatch`
- [x] 1.6 规格落盘：`specs/ability-parity/spec.md`、`specs/ability-host-profile/spec.md`（以 change 内 delta 形式，合并时机见 change 归档）

## 2. P0.5 门：设备身份 + 能力授权 + 短期令牌（浅做，必须）

- [x] 2.1 设备身份接入 ADR-0020 挑战-应答：`POST /api/abilities/cloud-access/devices/challenge` 发一次性 nonce，`POST /devices` 必须带 nonce + Ed25519 签名 + 公钥；nonce 绑 subject、防重放/跨设备/篡改过期（`lib/ability-device-challenge.js`，8/8）。宿主侧私钥只存安全存储是客户端责任，服务端只收公钥
- [x] 2.2 撤销面：控制面列已配对设备并撤销；撤销后下一个请求即 403（不依赖 TTL）
- [~] 2.3 授权五元组落库：`(主体) × ability@version × 工具子集 × 额度 × 有效期`。PG store 已实现（三张表 + 幂等 upsert + 撤销保时间戳 + 过期读侧过滤，`createPgCloudAccessStore`），**仍缺**：`PUT /api/abilities/grants` 这个面尚未接（当前 grant 由 `setGrant` 直接写），PG 版在 gate 环境无 PG 因而只由单测覆盖
- [x] 2.4 短期 scoped token 铸造与校验：绑定 tenant + digest + 工具白名单 + 配额 + TTL；只发引用，摘要不含凭据
- [x] 2.5 `heavy`（device/data/batch）强制身份；`light` 允许 `auth: none` 但必须显式声明并限流
- [x] 2.6 软配额：速率/并发限制 + 告警，不扣费不封禁
- [x] 2.7 规格落盘：`specs/ability-cloud-access-identity/spec.md`

## 3. P0.6 账：采样、归因、复算、效率指标（只做数据）

- [x] 3.1 事件采样字段：`ability-metering-sample/1`（tenant/subject/ability@version/tool/durationMs/bytes/status/residency/warmHit/traceId）
- [x] 3.2 归因缺失落 `unknown` 并在报表可见分桶（`unattributed.traceIds` 列出，不静默丢）
- [x] 3.3 可复算：按 `traceId` 去重、顺序无关、双跑同值；重放不新增行（内存与 PG 同语义，返回 null 即已记过）
- [x] 3.4 效率指标：`U`（activeSeconds / provisionedSlotSeconds）、`h`（warmHits / (warmHits+coldStarts)）、`R`（本机常驻 / 云侧占用）；`D`/`T` 留接口。分母缺失或为 0 → `ability_metrics_incomplete`，不出数
- [x] 3.5 只读报表：`scripts/ability-metering-report.mjs`（样本 JSONL 进，报表出：totals/byTenant/byAbility/unattributed + 可选 U/h/R）；`GET /api/abilities/cloud-access/metering/report` 只读复算
- [x] 3.6 阻断规则：缺 U/h/R 实测时 `efficiencyMetrics` 返回 `ability_metrics_incomplete` + missing 列表，调用方拿不到数字可引用
- [x] 3.7 规格落盘：`specs/ability-metering-data-model/spec.md`（取代原 `ability-hosting-metering`：本篇不做价目）

## 4. P0.7 端点注册表泛化 + `service` 契约（纯 facet 侧）

- [x] 4.1 `ability-service/1` schema 与校验（resourceProfile / endpoints / tools+quota / residency / dataBoundary / metering），未知键拒绝；可投影为 `ability-endpoints/1`
- [ ] 4.2 `lib/ability-endpoints.js` 泛化：按 `ability id@version` + digest 注册（不只 `fd-memory`/`library`），坏条目只进 `invalid`
- [ ] 4.3 平台按 `service.endpoints[]` 下发注册条目（凭据只放引用），审计摘要不含 url 凭据/token
- [ ] 4.4 失败语义：`heavy` 端点不可达 → `ability_service_unreachable`，不返回空结果；`hybrid` 降级产出 `degradedTools`
- [ ] 4.5 `data` 查询式工具面 + `export` 默认 `none`；`device` 窄工具面，无 shell 直通
- [x] 4.6 规格落盘：`specs/ability-service-face/spec.md`（端点注册表泛化的 delta 合并在该 spec 内）

## 5. P1 ability 作为部署单元（attached）

- [ ] 5.1 `ability-deployment/1` 生成器：`abilityRef` + `hostProfile` + `policy` + `residency` → 确定性单元（含 digest 与校验戳）
- [ ] 5.2 facet 端点：`POST/GET /api/abilities/deployments`、`POST /api/abilities/deployments/:id/retire`
- [ ] 5.3 `lib/ability-runtime.js` 支持远端解析缓存（命中部署单元 bundle digest，避免每回合回源）
- [ ] 5.4 万星侧接收带戳单元并运行（fd-wanxing 仓）；无戳/戳不符 → 拒绝并具名
- [ ] 5.5 真实回合验收：公有 ability 以 attached 部署，A2A 回合成功，契约事件带 `kernelVersion`
- [ ] 5.6 冻结：新增 pack 不得以内嵌 `mcpServers` 承载新能力

## 6. P1.5 on-demand 驻留档

- [ ] 6.1 `residency` 三档进部署单元与校验（缺省 `resident`，与现状逐字节一致）
- [ ] 6.2 会话面接入：`admit→bind→turn→release`，`sessionId`/工作区跨唤醒不变；重建失败显式失败
- [ ] 6.3 唤醒预算与分段：`profile/spawn/handshake/mcp_ready/first_signal`，超预算进观测，缺段记 `null`
- [ ] 6.4 幂等与防风暴：同会话并发只一次 `admit`；配额到顶立即拒绝
- [ ] 6.5 预热策略：`scheduled` 按 rhythm 预热；`on-demand` 只允许首信号预热
- [ ] 6.6 验收：释放后下一会话命中 warm 槽；7 天账可算唤醒/warm 命中/冷建与 `h`
- [ ] 6.7 规格落盘：`openspec/specs/agent-on-demand-residency/spec.md`；ADR 增补（驻留二元→三档）

## 7. P2 公有 ability 分发到客户本地

- [ ] 7.1 `ability-bundle/1` 导出：确定性打包，两次导出摘要一致
- [ ] 7.2 导入复用 `installPack` 管线：路径穿越/超限体积拒绝，摘要不符整体拒绝
- [ ] 7.3 平台签名与验签：`origin` + 签名；强制模式未签名拒绝
- [ ] 7.4 通道升级：`stable` 前移 → 本地 `refreshMount`；`retained` 语义与既有实现一致
- [ ] 7.5 本地导入端点 `POST /api/abilities/import-bundle`（与安装同 gate）
- [ ] 7.6 验收：篡改一字节整体拒绝；联网导入与 bundle 导入逐项等同

## 8. P3 重件服务面与经营面

- [ ] 8.1 `standalone` 模式：共享能力服务部署一次、多租户调用；按租户鉴权与配额
- [ ] 8.2 `device` 服务面：设备农场 + 窄工具 + 按租租用 + 单次配额
- [ ] 8.3 `data` 服务面：共享只读副本 + 查询推下 + `dataBoundary` 强制
- [ ] 8.4 `batch` 服务面：作业队列 + 断点续跑 + 结果投递
- [ ] 8.5 本地等价成本对照表（存储/带宽/设备/人力），作为价值证明与未来定价输入
- [ ] 8.6 验收：本地无整库副本可证；`export: none` 时原始行被拒；设备无 shell 直通

## 9. 跨切面

- [ ] 9.1 `docs/ability-layer.md` 增补：门、账、service 面、驻留档四节
- [x] 9.2 `product-blueprints/ability-layer.yaml` 增补故事（v21）：`us-ability-cloud-hosting`、`us-ability-cloud-access-identity`、`us-ability-metering-data-model`（ready）+ `us-ability-on-demand-residency`（draft，只到可判定层）
- [ ] 9.3 `docs/ability-portfolio/` 首批迁移实录（公有 ability → attached 部署 → 本地 bundle → parity → remote 调用一次）
- [ ] 9.4 可携带性演练：bundle + 数据 + 治理快照导出；重件能力明确标注"不可导出"
