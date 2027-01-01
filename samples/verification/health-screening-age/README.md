# health-screening-age — 健康方向真引擎样板

把「健康」这个方向压成一个可跑的东西：**一条真实筛查规则交给 CQL 官方 JS 参考引擎执行，再把每个患者的判词与外部手算基准逐条比对。**

## 为什么用 CQL 而不是自己写判断

CQL（Clinical Quality Language）是 HL7 的临床质量语言标准，`cql-execution` 是 CQFramework 的官方 JavaScript 参考实现，广泛用于 eCQM 与 FHIR 规则执行。
我们只做接线和复核，不自建临床规则引擎（INV-8）。
好处是规则可以整段交给行业既有工具，坏处是**引擎给不出判词时最容易被糊成 false** —— 这正是本样板要证伪的点。

## 三态（实测）

| 队列 | 场景 | 输出 | 退出码 |
| --- | --- | --- | --- |
| `cohort-clean.json` | 3 人全部对上 | `pass cohort_match (cohort_match: 3/3 与手算基准一致)` | 0 |
| `cohort-shifted.json` | 把 p2 生日改到区间内 | `fail cohort_match (cohort_mismatch: p2 expect=false got=true)` | 1 |
| `cohort-missing-dob.json` | p4 缺出生日期 | `undetermined cohort_match (evidence_incomplete: p4(...); matched 3/4)` | 1 |
| 引擎缺失 / 指到空目录 | — | `undetermined ... (no_verifier ...)` | 1 |

第三行是健康方向的关键：**「不知道」不是「不符合」**。把缺证据的判词折成 false，会让命中率系统性偏低，而且没人看得出来。

## 规则本身

`measure.elm.json` 是一条 40–75 岁筛查区间规则（ELM，由 CQL 编译产物形态承载）：

```
parameter MeasurementPeriod default Interval[DateTime(2023,1,1), DateTime(2024,1,1))
define InScreeningAgeRange:
  AgeInYearsAt(start of MeasurementPeriod) >= 40
    and AgeInYearsAt(start of MeasurementPeriod) < 75
```

期望值写在 `expected.json`，是**按 2023-01-01 周岁手算**的外部基准，不是引擎跑出来再回填的（否则就是自证）。

## 跑法

```bash
cd samples/verification/health-screening-age
npm install                 # 只装 cql-execution（国内走 registry.npmmirror.com）
node check.mjs clean        # pass
node check.mjs shifted      # fail
node check.mjs missing-dob  # undetermined

# 整条探针（三态 + 引擎指空），有引擎的机器上加 --require-engine
node ../../../scripts/probe-verification-sample-health.mjs --scenario acc-us-vs-sample-domain-health-1 --require-engine
```

零配置起样板：`node scripts/ability-init.mjs --template health-screening-age --out /tmp/x`（引擎需要就地 `npm install`）。

## 边界（不要越界使用）

- 本样板证明的是「规则逻辑与手算标准一致」，**不证明临床正确性**。阈值、适用人群、排除条件必须由签字人确认（`metrics.yaml` 的 `owner`）。
- 现在跑的是 Simple 模型队列。接真实数据要换 `cql-exec-fhir` 的 `PatientSource` + 机构 EHR，证据形态不变。
- CQL 用的是 JS 参考实现，数值精度受 JS `Number` 限制（引擎自述的限制），涉及剂量/单位换算的规则必须另行标注误差界。
