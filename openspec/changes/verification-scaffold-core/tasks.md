# Tasks: verification-scaffold-core

六个包（pkt-001..pkt-006）文件集互不重叠，按 `design.md` D7 归属；跨包结构以 D1–D6 schema 为准，不 import 对方未落地模块。

## pkt-001 `us-vs-kernel-tri-state`（判定核）

- [ ] 新增 `lib/verification-kernel.js`：实现 `evaluate(claim, {maxLevel})` 的三态短路判定（D1.1 五步）与 `combine(verdicts)` 最弱环组合（D1.3），导出 `VERDICT_REASONS` 封闭枚举
- [ ] 新增 `scripts/probe-verification-kernel.mjs`：`acc-us-vs-kernel-tri-state-1`（缺证据 → `undetermined`/`missing_evidence` 且非 `pass`；证据超出等级 → `no_verifier`）与 `acc-us-vs-kernel-tri-state-2`（含 `undetermined` 子的组合 → 父 `undetermined`/`weakest_child`、父 `bound >= max(child.bound)`、`demoted_by` 记子件 id）
- [ ] 新增 `docs/verification/kernel.md`：判定顺序、reason 枚举、组合规则的对外说明（与 D1 同源）

## pkt-002 `us-vs-ability-manifest`（manifest 契约）

- [ ] 新增 `lib/ability-manifest.js`：`validate(manifest)` 六槽必填 + 实现字段硬拒绝（`MANIFEST_SLOT_MISSING` / `MANIFEST_IMPLEMENTATION_FORBIDDEN`），`resolve(manifest, registry)` 绑定缺失降级（`degraded` + `binding_missing` + `effectiveGrades` 子集且不高于 L1）
- [ ] 新增 `schemas/ability-manifest.schema.json`：`ability-manifest/1` 的 JSON Schema，`implementation`/`memory_config`/`rbac_policy`/`code`/`entry`/`handler` 显式 `false`
- [ ] 新增 `scripts/probe-ability-manifest.mjs`：`acc-us-vs-ability-manifest-1`（合法件通过且输出六槽摘要；带 `implementation` 的件被 `MANIFEST_IMPLEMENTATION_FORBIDDEN` 拒绝且不写产物）与 `acc-us-vs-ability-manifest-2`（缺 `memory` 绑定 → `degraded`/`binding_missing`，`effectiveGrades` 为 `["L1"]`，整体非 blocked）
- [ ] 新增 `docs/verification/ability-manifest.md`：六槽含义、禁止字段理由、降级语义

## pkt-003 `us-vs-provider-contract`（provider 接口）

- [ ] 新增 `lib/verification-providers/index.js`：`register/get/list` 注册表（重复 id 需 `replace: true`，否则 `PROVIDER_DUPLICATE`）
- [ ] 新增五类 provider 与内置实现：`memory.js`(`local-json`)、`rbac.js`(`allow-all`)、`verifier.js`(`l0-numeric`，`maxLevel()="L0"`，超等级返回 `undetermined`/`not_implemented`)、`ontology.js`(`static-map`)、`paradigm-runner.js`(`passthrough`)
- [ ] 新增 `scripts/probe-verification-providers.mjs`：`acc-us-vs-provider-contract-1`（两份 memory 实现互换后 `check`/`read` 返回同 schema 字段集、`list` 可枚举实现 id）与 `acc-us-vs-provider-contract-2`（`L2` claim 在只有 L0 的环境 → `undetermined`/`not_implemented`，非 `pass` 且不抛错）

## pkt-004 `us-vs-label-signature`（标签签名与 weakest）

- [ ] 新增 `lib/ability-label.js`：`signLabel` / `verifyLabel`（ed25519，canonical-json 排序键，签名覆盖除 `signature` 外全部字段）、`combineLabels`（grade 取最弱、bound 取 max、列 `weakest`）、`checkQuartet`
- [ ] 新增 `scripts/ability-label-sign.mjs`：对件目录生成/校验标签的 CLI（`--sign` / `--verify` / `--json`）
- [ ] 新增 `samples/verification/keys/`：test-only ed25519 密钥对与 README（明确不可用于生产）
- [ ] 新增 `scripts/probe-ability-label.mjs`：`acc-us-vs-label-signature-1`（原件验签通过；篡改 `grade` 后 `LABEL_SIGNATURE_INVALID`，原文件不变、不降级为 `unverified`）与 `acc-us-vs-label-signature-2`（`platform` + `unverified` 组合 → 不拒绝、`grade=unverified`、`weakest` 列出该件、`bound` 取 max）

## pkt-005 `us-vs-domain-scan`（四问扫描）

- [ ] 新增 `lib/verification-scan.js`：`scan(domainSpec)` 输出 `verification-scan/1` 四问答案、`grade`（local→L1 / delegated→L2 / literature→L3）、`verdict`、`next`
- [ ] 新增 `scripts/verification-scan.mjs`：读 `--spec <json>` 输出扫描结果（`--json` / 人类可读两种）
- [ ] 新增 `scripts/probe-verification-scan.mjs`：`acc-us-vs-domain-scan-1`（local 源 → `grade=L1` 且四问齐全、含 `q3_cost`）与 `acc-us-vs-domain-scan-2`（`target.measurable=false` → `verdict=blocked`、`next` 列 metric/unit/tolerance/owner 待签字段、`templateGenerated=false`）

## pkt-006 `us-vs-sample-fan`（样板与零配置）

- [ ] 新增 `samples/verification/fan-axial/`：`manifest.yaml`（合 D2）、`metrics.yaml`（含 owner 待签位）、`sample.csv`、自包含 `check.mjs`（D1.1 第 3–5 步内联语义，证据缺失 → `undetermined`）、`README.md`（十分钟步骤）
- [ ] 新增 `scripts/ability-init.mjs`：`--template fan-axial --out <dir>` 复制并在 `--self-check` 时就地跑 `check.mjs`；打印下一步命令
- [ ] 新增 `scripts/probe-verification-sample.mjs`：`acc-us-vs-sample-fan-1`（空目录 + 默认模板 → 生成文件齐全且自检 `pass`，无网络）与 `acc-us-vs-sample-fan-2`（改越界值 → `fail`；删证据字段 → `undetermined`；两者均非 `pass`）

## 收口

- [ ] 六个探针全绿：`node scripts/probe-verification-kernel.mjs && node scripts/probe-ability-manifest.mjs && node scripts/probe-verification-providers.mjs && node scripts/probe-ability-label.mjs && node scripts/probe-verification-scan.mjs && node scripts/probe-verification-sample.mjs`
- [ ] `node scripts/check-product-blueprint.mjs --strict` 与 `node scripts/check-product-blueprint.mjs changes --strict` 通过
- [ ] 六条故事状态由聚合器裁决，不手改 `verified`
