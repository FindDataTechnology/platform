---
stories: [us-ability-cloud-hosting, us-ability-cloud-access-identity, us-ability-metering-data-model, us-ability-on-demand-residency]
---

# ability-hosting — Ability 成为可部署、可托管、可被本地调用的单元

## Stories

- `us-ability-cloud-hosting` — 同一份 ability 既能装进客户本地，也能以 service 面跑在万星；两边语义由闸门逐字节比对，差异只准出现在显式 `enhancement[]` 里
- `us-ability-cloud-access-identity` — 本地调云端 ability 前必须登录：设备身份（Ed25519 挑战）、按 `ability@version × 工具子集 × 额度 × 有效期` 收窄的短期令牌、单一裁决点、撤销即失效
- `us-ability-metering-data-model` — 先有可复算的计量数据（采样 → 归因 → 按 traceId 去重聚合 → U/h/R 效率指标），价目后置
- `us-ability-on-demand-residency` — 只有调用才起、空闲不常驻（draft：本篇只到宿主档案与驻留声明的可判定层，唤醒本体未实现）

## 为什么

万星现在能部署 agent 与 pack，Ability 却只能作为 pack 的内部引用被"带着走"：不能独立上线、独立灰度、独立下线。
同时 Ability 的运行态库是每宿主本地一份（`lib/ability-runtime.js` 打开宿主自己的 store），"云上发布的能力"和"客户本地能用的能力"
之间没有制品搬运与同 digest 保证——这是"客户感知到能力差异"的唯一真实来源。

而真正的生意前提是：客户把智能体与能力体系托管到万星，我方负责安全与持续运维，
靠云端池化带来的资源账优势拿利润。要做到这点，必须先让"本地与云一致"成为一道能拦发布的闸门，
再让"本地调云端"有身份、有裁决、有数据可复算，而不是一句承诺。

## 做什么

1. **`ability-host-profile/1`**：宿主自报能力档案（`mountModes`/`isolation`/`egress`/`warmPool`/`redundancy`/`channelRouting`/`releaseLag`），
   字段集封闭，未知键直接拒；缺失字段落 `null`/`[]` 并进 `unsupported`。
2. **`parity/1`**：同一 ability 在两个落位跑同一套 conformance，五项语义（`snapshotDigest`/`contract`/`toolSurface`/`promptSegment`/`scenarioStructure`）
   任一不等即 `blocked`；运行质量差异只进 `enhancement[]`。kernel 版本不锁步在比较**之前**就阻断。
3. **`ability-deploy-stamp/1`**：部署单元带 `{digest, kernelVersion}` 校验戳，万星只运行带戳单元，缺戳/错戳分别报
   `ability_stamp_invalid` / `ability_kernel_mismatch` / `ability_digest_mismatch` / `ability_version_mismatch`。
4. **`ability-service/1` 第五交付面**：`device`/`data`/`batch` 三类共享资源，窄工具面 + 单次配额 + `dataBoundary`，
   可投影成既有 `ability-endpoints/1` 一行，本地工具名与失败码与本地形态一致。
5. **云端访问门**：设备身份（挑战-应答签名）、短期令牌（HMAC、TTL ≤3600s、按能力与工具收窄）、
   单一裁决点 `decideAbilityAccess`（撤销 → 未登录 → 令牌 → 授权 → 软配额，deny 优先）、撤销即失效。
6. **计量只做数据**：`ability-metering-sample/1` 采样 → 归因（缺租户落 `unknown` 且报表可见）→ 按 `traceId` 幂等聚合 →
   `U`（利用率）/`h`（warm 命中率）/`R`（云侧 vs 本机常驻资源比）；分母缺失或为 0 时拒绝出数。
7. **不动 agent 侧语法**：`abilityRefs` 不变、`ability/1` 不新增必填字段、旧 ability（无 `endpoint`）继续走市场目录兜底。

## 不做什么

- 不做价目、扣费、发票、提现：先定死数据形状；报表可被第三方复算，但不出价格
- 不承诺"远端与本地同延迟"；不承诺重件能力（设备农场 / 几十 GB 库）可导出搬走
- 不做客户侧用户体系（先只做设备身份 + 能力授权）
- on-demand 唤醒本体（沙箱冷启、warm 池、会话跨唤醒不变）不在本篇代码范围，只登记为 draft 故事
- 不改 ACP/ACL 协议本身，不新建第二套注册中心
