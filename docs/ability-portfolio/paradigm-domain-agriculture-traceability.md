# 农业溯源域收敛：单方案留 entry 并补能力声明（2027-01-02）

## 现状

- 扫描前：{'entry': 1}；扫描后：{'entry': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| agriculture-traceability-roles | facet | 3 | 1 | — | erp-ledger-core@^1 | entry |

## 判定

唯一 entry 为 `agriculture-traceability-roles`；给 entry 补 `erp-ledger-core@^1` 声明。

## 改动

写 `agriculture-traceability.json`；给 entry 补 `erp-ledger-core@^1`。

## 未闭合

无待上收包；农业溯源域 active=1。
