# 企才（教育观察）资产域收敛：保留观察资产（2027-01-02）

## 现状

- 扫描前：{'keep-asset': 1}；扫描后：{'keep-asset': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| edu-watch-fleet | fleet | 0 | 1 | 0 | — | keep-asset |

## 判定

qicai 只有 `edu-watch-fleet` 一个 0 岗位观察资产，无候选 fleet entry；按资产保留。

## 改动

写 `qicai.json`（entry=null，keepAsset 1）。

## 未闭合

无待上收包；qicai 资产域 active=1。
