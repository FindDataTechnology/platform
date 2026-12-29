# verification-scaffold-core Specification

## Purpose

把「AI-native 验证脚手架」的最小可跑内核钉死在可复议的判据上：判定核的三态与最弱环组合、ability manifest 的六槽与实现字段硬拒绝、五类 provider 的固定接口与未实现等级的显式 `undetermined`、标签签名与 weakest 组合、领域四问扫描的两个死法、以及零配置样板自检的区分力。全部判据都是仓内可复跑的 `node scripts/probe-*.mjs --story … --scenario …`，不依赖网络、线上服务或外部仿真引擎；每条场景必须含反例，happy path 单跑不构成通过。

## ADDED Requirements

### Requirement: acc-us-vs-kernel-tri-state-1 证据

`scripts/probe-verification-kernel.mjs --story us-vs-kernel-tri-state --scenario acc-us-vs-kernel-tri-state-1` SHALL 核验判定核在证据缺失与校验等级不足两种情形下都返回 `undetermined` 且绝不返回 `pass`，并带封闭枚举内的具名 reason。

#### Scenario: 缺证据与等级不足均返回 undetermined

- **WHEN** 运行 `node scripts/probe-verification-kernel.mjs --story us-vs-kernel-tri-state --scenario acc-us-vs-kernel-tri-state-1`
- **THEN** 退出 0 并输出 `pass us-vs-kernel-tri-state.acc-us-vs-kernel-tri-state-1`：`evidence` 为空数组的 claim 经 `evaluate` 得到 `state=undetermined`、`reason=missing_evidence`；`level=L2` 而 `maxLevel=L0` 的 claim 得到 `state=undetermined`、`reason=no_verifier`；两者 `state` 均不等于 `pass`；`reason` 均属于 `VERDICT_REASONS` 封闭枚举；另有一条区间完全落在目标内的 claim 得到 `pass`、`reason=within_tolerance` 作为对照，证明探针能区分三态而非恒返回同一值

### Requirement: acc-us-vs-kernel-tri-state-2 证据

`scripts/probe-verification-kernel.mjs --story us-vs-kernel-tri-state --scenario acc-us-vs-kernel-tri-state-2` SHALL 核验组合裁决取最弱环、父误差界不小于子件最大误差界，并记录造成降级的子件 id。

#### Scenario: 组合取最弱环且误差界单调变宽

- **WHEN** 运行 `node scripts/probe-verification-kernel.mjs --story us-vs-kernel-tri-state --scenario acc-us-vs-kernel-tri-state-2`
- **THEN** 退出 0 并输出 `pass us-vs-kernel-tri-state.acc-us-vs-kernel-tri-state-2`：对 `[pass(bound=0.2), undetermined(bound=0.9)]` 调用 `combine` 得到父 `state=undetermined`、`reason=weakest_child`、父 `bound>=0.9` 且等于子件最大 `bound`；`demoted_by` 含该 `undetermined` 子件 id；对 `[pass, fail]` 组合父 `state=fail` 且 `demoted_by` 含 `fail` 子件 id；对全 `pass` 组合父 `state=pass` 且 `bound` 为子件最大 `bound`

### Requirement: acc-us-vs-ability-manifest-1 证据

`scripts/probe-ability-manifest.mjs --story us-vs-ability-manifest --scenario acc-us-vs-ability-manifest-1` SHALL 核验六槽必填、实现字段硬拒绝、以及拒绝时零产物副作用。

#### Scenario: 六槽齐备通过，实现字段具名拒绝且不写产物

- **WHEN** 运行 `node scripts/probe-ability-manifest.mjs --story us-vs-ability-manifest --scenario acc-us-vs-ability-manifest-1`
- **THEN** 退出 0 并输出 `pass us-vs-ability-manifest.acc-us-vs-ability-manifest-1`：六槽齐备的 manifest 经 `validate` 返回 `ok=true` 且 `slots` 含 `requires`、`grades`、`contract`、`ontology_ext`、`paradigm`、`provider_prefs` 六个键；缺 `paradigm` 的件返回 `ok=false`、`code=MANIFEST_SLOT_MISSING`、`path` 指向 `paradigm`；带 `implementation` 的件返回 `ok=false`、`code=MANIFEST_IMPLEMENTATION_FORBIDDEN`，以 `memory_config`、`rbac_policy`、`code`、`entry`、`handler` 逐项替换时同样被拒；全部拒绝路径均不产生 `--out` 文件（临时目录写入前后文件清单一致）

### Requirement: acc-us-vs-ability-manifest-2 证据

`scripts/probe-ability-manifest.mjs --story us-vs-ability-manifest --scenario acc-us-vs-ability-manifest-2` SHALL 核验 provider 绑定缺失时只降级、不整体阻断，且降级等级是声明等级的子集。

#### Scenario: 绑定缺失降级为 degraded 而非 blocked

- **WHEN** 运行 `node scripts/probe-ability-manifest.mjs --story us-vs-ability-manifest --scenario acc-us-vs-ability-manifest-2`
- **THEN** 退出 0 并输出 `pass us-vs-ability-manifest.acc-us-vs-ability-manifest-2`：`requires.providers=[verifier,memory]` 的 manifest 在注册表只有 `verifier` 时 `resolve` 得到 `state=degraded`、`binding_missing=["memory"]`、`effectiveGrades=["L1"]`，整体状态不等于 `blocked` 且不抛错；`effectiveGrades` 是 `manifest.grades` 的子集且最高不超过 `L1`；`downgraded` 含指向 `memory` 与目标等级 `L1` 的条目；注册表补齐 `memory` 后同一 manifest 解析为 `state=ok`、`effectiveGrades` 等于声明 `grades`

### Requirement: acc-us-vs-provider-contract-1 证据

`scripts/probe-verification-providers.mjs --story us-vs-provider-contract --scenario acc-us-vs-provider-contract-1` SHALL 核验同类 provider 的两份实现可互换、返回结构一致，注册表可枚举实现 id，且重复注册需显式 replace。

#### Scenario: 同接口两份实现互换后结构一致

- **WHEN** 运行 `node scripts/probe-verification-providers.mjs --story us-vs-provider-contract --scenario acc-us-vs-provider-contract-1`
- **THEN** 退出 0 并输出 `pass us-vs-provider-contract.acc-us-vs-provider-contract-1`：`memory` 类注册 `local-json` 与探针自带 `in-memory` 两份实现后 `list("memory")` 同时枚举到两个 id；以同一组 `read/write` 参数分别调用，两次返回对象的键集合相同；`verifier` 类两份实现（`l0-numeric` 与探针自带同语义实现）对同一 claim 返回 `schema=verification-verdict/1` 且字段集相同；重复注册同 id 未带 `replace:true` 时返回 `code=PROVIDER_DUPLICATE`，带 `replace:true` 时覆盖成功

### Requirement: acc-us-vs-provider-contract-2 证据

`scripts/probe-verification-providers.mjs --story us-vs-provider-contract --scenario acc-us-vs-provider-contract-2` SHALL 核验未实现的校验等级显式返回 `undetermined` / `not_implemented`，既不抛错也不 fail-open 成 `pass`。

#### Scenario: 只有 L0 时 L2 claim 得 not_implemented

- **WHEN** 运行 `node scripts/probe-verification-providers.mjs --story us-vs-provider-contract --scenario acc-us-vs-provider-contract-2`
- **THEN** 退出 0 并输出 `pass us-vs-provider-contract.acc-us-vs-provider-contract-2`：`verifier` 内置 `l0-numeric` 的 `maxLevel()` 为 `L0`；`level=L2` 的 claim 经该 provider `check` 得到 `state=undetermined`、`reason=not_implemented`，调用不抛异常，且 `state` 不等于 `pass`；`level=L0` 的同一 claim 在拿到方案内证据后得到 `pass`，证明拒绝来自等级而非恒返回 undetermined；同时断言不存在的 provider 类或 id 查询返回 `code=PROVIDER_NOT_FOUND` 而不是静默空实现

### Requirement: acc-us-vs-label-signature-1 证据

`scripts/probe-ability-label.mjs --story us-vs-label-signature --scenario acc-us-vs-label-signature-1` SHALL 核验标签签名可验、篡改即验签失败，且失败不修改输入文件、不静默降级为 `unverified`。

#### Scenario: 篡改标签后验签失败且无副作用

- **WHEN** 运行 `node scripts/probe-ability-label.mjs --story us-vs-label-signature --scenario acc-us-vs-label-signature-1`
- **THEN** 退出 0 并输出 `pass us-vs-label-signature.acc-us-vs-label-signature-1`：用 `samples/verification/keys/` 的 test-only ed25519 密钥对签出的 `ability-label/1` 经 `verifyLabel` 返回 `ok=true`；把 `grade` 从 `platform` 改成 `verified@L2` 后验签返回 `ok=false`、`code=LABEL_SIGNATURE_INVALID`；篡改前后磁盘上标签文件字节不变（失败不写回、不把等级改成 `unverified`）；缺 `contract_digest` 的标签经 `checkQuartet` 返回 `LABEL_QUARTET_INCOMPLETE` 且仅为告警不阻断

### Requirement: acc-us-vs-label-signature-2 证据

`scripts/probe-ability-label.mjs --story us-vs-label-signature --scenario acc-us-vs-label-signature-2` SHALL 核验未验件可进入组合、组合打 weakest 标记、组合误差界取各件最大。

#### Scenario: 未验件进入组合只降级不拒绝

- **WHEN** 运行 `node scripts/probe-ability-label.mjs --story us-vs-label-signature --scenario acc-us-vs-label-signature-2`
- **THEN** 退出 0 并输出 `pass us-vs-label-signature.acc-us-vs-label-signature-2`：`platform(bound=0.2)` 与 `unverified(bound=0.9)` 两个已签名件经 `combineLabels` 返回 `grade=unverified`、`bound=0.9`、`weakest` 含 `unverified` 件 id，且组合操作返回 `ok=true`（不拒绝、不抛错）；`platform(bound=0.2)` 与 `verified@L2(bound=0.5)` 组合返回 `grade=verified@L2`、`bound=0.5`、`weakest` 含该 `verified@L2` 件；全部 `platform` 件组合返回 `grade=platform` 且 `weakest=[]`

### Requirement: acc-us-vs-domain-scan-1 证据

`scripts/probe-verification-scan.mjs --story us-vs-domain-scan --scenario acc-us-vs-domain-scan-1` SHALL 核验四问结论齐全、来源等级映射正确、单次校验成本可见。

#### Scenario: local 源得 L1 且四问齐全

- **WHEN** 运行 `node scripts/probe-verification-scan.mjs --story us-vs-domain-scan --scenario acc-us-vs-domain-scan-1`
- **THEN** 退出 0 并输出 `pass us-vs-domain-scan.acc-us-vs-domain-scan-1`：`verifier_source=local` 的 `domain-spec/1` 经 `scan` 输出 `schema=verification-scan/1`，含 `q1_verifier`、`q2_coverage`、`q3_cost`、`q4_measurable` 四问答案；`grade=L1`；`q3_cost` 呈现 `cost_per_run` 的值与单位；`next` 非空且指向判定核入口；另以 `delegated` 与 `literature` 各跑一次分别得到 `grade=L2` 与 `grade=L3`，证明映射不是常量

### Requirement: acc-us-vs-domain-scan-2 证据

`scripts/probe-verification-scan.mjs --story us-vs-domain-scan --scenario acc-us-vs-domain-scan-2` SHALL 核验目标不可测时输出 blocked、要求先签指标契约、且不静默降级也不生成样板。

#### Scenario: 目标不可测则 blocked 并要求签指标契约

- **WHEN** 运行 `node scripts/probe-verification-scan.mjs --story us-vs-domain-scan --scenario acc-us-vs-domain-scan-2`
- **THEN** 退出 0 并输出 `pass us-vs-domain-scan.acc-us-vs-domain-scan-2`：`target.measurable=false`、`target.text="更好用"` 的 spec 经 `scan` 得到 `verdict=blocked`，`next.requiresContractSignature=true` 且待签字段含 `metric`、`unit`、`tolerance`、`owner`；`templateGenerated=false`（不产出样板）；`verdict` 不等于 `draft`；把同一 spec 的 `measurable` 改为 `true` 并补 `metric/unit/tolerance` 后重跑得到非 `blocked`，证明 blocked 来自目标不可测而非恒返回 blocked

### Requirement: acc-us-vs-sample-fan-1 证据

`scripts/probe-verification-sample.mjs --story us-vs-sample-fan --scenario acc-us-vs-sample-fan-1` SHALL 核验一条命令生成样板工程、文件齐全、自检通过且不依赖网络。

#### Scenario: 空目录一条命令生成样板并自检通过

- **WHEN** 运行 `node scripts/probe-verification-sample.mjs --story us-vs-sample-fan --scenario acc-us-vs-sample-fan-1`
- **THEN** 退出 0 并输出 `pass us-vs-sample-fan.acc-us-vs-sample-fan-1`：对临时空目录执行 `node scripts/ability-init.mjs --template fan-axial --out <tmpdir> --self-check` 后退出 0，`<tmpdir>` 内存在 `manifest.yaml`、`metrics.yaml`、`sample.csv`、`check.mjs`、`README.md`；`manifest.yaml` 通过 ability-manifest 六槽校验（`slot` 六键齐全）；`check.mjs` 就地运行输出 `pass` 且退出 0；全程无网络调用（探针以 `--offline` 断言并核对未读取环境变量里的远端配置）

### Requirement: acc-us-vs-sample-fan-2 证据

`scripts/probe-verification-sample.mjs --story us-vs-sample-fan --scenario acc-us-vs-sample-fan-2` SHALL 核验样板自检对越界与缺证据分别给出 `fail` 与 `undetermined`，证明判据有区分力而非自证。

#### Scenario: 越界得 fail、缺证据得 undetermined

- **WHEN** 运行 `node scripts/probe-verification-sample.mjs --story us-vs-sample-fan --scenario acc-us-vs-sample-fan-2`
- **THEN** 退出 0 并输出 `pass us-vs-sample-fan.acc-us-vs-sample-fan-2`：把 `sample.csv` 的目标指标值改成超出 `target.tolerance` 区间后跑 `check.mjs`，输出 `fail` 且非零退出；把证据列的数值清空后跑 `check.mjs`，输出 `undetermined` 且非零退出；两次都不是 `pass`；把数值改回区间内跑 `check.mjs` 输出 `pass` 且退出 0，证明三次结果随输入变化而不是恒定值

### Requirement: 声明与蓝图双侧登记

`openspec/changes/verification-scaffold-core/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述 12 条场景；`product-blueprints/verification-scaffold.yaml` 的六条故事 MUST 在 `links.changes` 登记 `verification-scaffold-core` 且 `status` 保持 `draft`。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs verification-scaffold-core` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/verification-scaffold.yaml`
- **THEN** 前者输出 `verification-scaffold-core: 12 scenario declaration(s) valid`（exit 0），后者 strict 通过且六条故事 `status` 仍为 `draft`
