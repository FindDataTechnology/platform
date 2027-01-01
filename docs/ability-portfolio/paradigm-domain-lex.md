# LEX 域收敛：营销 entry + 三支舰队折叠（2027-01-02）

## 现状

- 扫描前：{'needs-ability': 3, 'entry': 1, 'keep-asset': 1}；扫描后：{'folded': 3, 'entry': 1, 'keep-asset': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| esign-contract-fleet | fleet | 1 | 1 | 0 | — | folded |
| lex-marketing-fleet | fleet | 4 | 0 | 0 | artifact-building@^1 | entry |
| lex-surface-orientation | guide | 0 | 1 | 0 | — | keep-asset |
| statute-update-fleet | fleet | 3 | 0 | 0, 1 | artifact-building@^1 | folded |
| zhengxin-watch-fleet | fleet | 3 | 0 | 0, 1 | artifact-building@^1 | folded |

## 判定

唯一 entry 为 `lex-marketing-fleet`；三支 needs-ability 舰队（esign/statute/zhengxin）折叠到 entry，`lex-surface-orientation` 保留为定位资产。法规检索/政心监测/产物面分别由 `legal-research@^1` / `policy-transmission-analysis@^1` / `artifact-building@^1` 承接。

## 改动

写 `lex.json`；`apply --write` 折叠 3 个包。

## 未闭合

无待上收包；lex 域 active=2（entry + 定位资产）。
