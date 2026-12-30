---
stories: [us-vs-sample-domain-health]
domain: facet
---

# Proposal：健康方向真引擎样板（CQL 官方参考实现）

## 背景

四个方向里，健康是唯一「行业既有基准不是物理/形式化工具，而是标准 + 规则语言」的方向：
HL7 CQL 是临床质量语言标准，`cql-execution` 是 CQFramework 官方 JS 参考实现。
按 INV-8（校验侧继承行业基准、不自建），健康方向应当接线到它，而不是自己写 if/else 判临床规则。

另一个被证伪的假设更重要：**引擎给不出判词时，会不会被悄悄折成 false**。
缺出生日期的人本来应该 `unknown`，折成 `false` 会让命中率系统性偏低且无人察觉。

## 范围

- `samples/verification/health-screening-age/`：ELM 规则、三个被测队列、外部手算基准、自检脚本、README
- `scripts/probe-verification-sample-health.mjs`：两场景（三态 + 零配置起样板），含 `--allow-env-gated` / `--require-engine`

## 不在本 change 范围

- 不接 FHIR 数据模型与机构 EHR（`cql-exec-fhir` 是下一步），不接 VSAC 术语服务。
- 不判断临床正确性：阈值与适用人群由签字人确认，本 change 只证明「逻辑与手算标准一致」。

## Stories

- `us-vs-sample-domain-health`

## 验收目标

两条场景由 `acceptance.yaml` 以 `command-succeeds` 声明：有引擎的机器跑全量断言（干净队列 pass / 错队列 fail / 缺出生日期 undetermined / 引擎指空不回退），
无引擎的机器只输出显式 `env_gated`，绝不输出 `pass`。
