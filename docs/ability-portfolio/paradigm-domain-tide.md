# 潮汐开发域收敛：roles 留 entry，壳包折叠（2027-01-02）

## 现状

- 扫描前：{'keep-asset': 1, 'entry': 1}；扫描后：{'folded': 1, 'entry': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| tide-coding-fleet | fleet | 0 | 0 | 0 | — | folded |
| tide-coding-roles | facet | 7 | 14 | 0, 1, blueprint-author, fd-memory | facet-tide-sprint@^1 | entry |

## 判定

唯一 entry 为 `tide-coding-roles`（7 岗 14 技能）；`tide-coding-fleet` 是 0 岗位壳包，折叠到 roles。

## 改动

写 `tide.json`；给 `tide-coding-roles` 补 `facet-tide-sprint@^1` 声明；`apply --write` 折叠 `tide-coding-fleet`。

## 未闭合

无待上收包；潮汐域 active=1。
