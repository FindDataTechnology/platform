# verification-scaffold-label Specification

## Purpose

分发的正确形态是「不受约束、只受标注」：谁都能发件到 Market/GitHub/zip，但标签必须签名可验；未验件能进组合，组合必须打 weakest。不做许可制，也不做静默拒绝。

## ADDED Requirements

### Requirement: acc-us-vs-label-signature-1 证据

标签签名可验、篡改即验签失败，且失败不修改输入文件、不静默降级为 `unverified`。

#### Scenario: 篡改标签后验签失败且无副作用

- **WHEN** 运行 `node scripts/probe-ability-label.mjs --story us-vs-label-signature --scenario acc-us-vs-label-signature-1`
- **THEN** 退出 0 并输出 `pass us-vs-label-signature.acc-us-vs-label-signature-1`：用 `samples/verification/keys/` 的 test-only ed25519 密钥签出的 `ability-label/1` 经 `verifyLabel` 返回 `ok=true`；把 `grade` 从 `platform` 改成 `verified@L2` 后返回 `ok=false`/`code=LABEL_SIGNATURE_INVALID`；篡改前后磁盘标签字节不变（不写回、不改成 `unverified`）；缺 `contract_digest` 的标签经 `checkQuartet` 返回 `LABEL_QUARTET_INCOMPLETE` 且仅告警不阻断

### Requirement: acc-us-vs-label-signature-2 证据

未验件可进入组合、组合打 weakest 标记、组合误差界取各件最大。

#### Scenario: 未验件进入组合只降级不拒绝

- **WHEN** 运行 `node scripts/probe-ability-label.mjs --story us-vs-label-signature --scenario acc-us-vs-label-signature-2`
- **THEN** 退出 0 并输出 `pass us-vs-label-signature.acc-us-vs-label-signature-2`：`platform(bound=0.2)` 与 `unverified(bound=0.9)` 两个已签名件经 `combineLabels` 得 `grade=unverified`、`bound=0.9`、`weakest` 含 `unverified` 件 id，且返回 `ok=true`（不拒绝不抛错）；`platform`+`verified@L2(0.5)` 得 `grade=verified@L2`、`bound=0.5`、`weakest` 含该件；全 `platform` 得 `grade=platform`、`weakest=[]`
