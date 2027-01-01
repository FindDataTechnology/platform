# 餐饮域收敛：行业值守 entry + 日结岗包折叠（2027-01-02）

## 现状

- 扫描前：{'needs-ability': 1, 'entry': 1}；扫描后：{'folded': 1, 'entry': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| restaurant-dailyclose-roles | facet | 4 | 1 | 0, fd-erp-ledger-mcp | — | folded |
| restaurant-industry-watch-fleet | fleet | 3 | 1 | 0, 1, 2 | artifact-building@^1 | entry |

## 判定

唯一 entry 为 `restaurant-industry-watch-fleet`；`restaurant-dailyclose-roles` 的门店日结/确认门能力上收 `erp-ledger-core@^1` 后折叠到 entry。

## 改动

写 `restaurant.json`；`apply --write` 折叠 1 个包。

## 未闭合

无待上收包；restaurant 域 active=1。
