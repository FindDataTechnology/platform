# 投研域收敛：评测留 entry，铸造上收（2027-01-02）

## 现状

- 扫描前：{'needs-ability': 1, 'folded': 2, 'entry': 1}；扫描后：{'folded': 3, 'entry': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| invest-team-forge | fleet | 3 | 0 | 0, 1, 2, 3, 4 | fleet-forging@^1 | folded |
| invest-team-forge-roles | facet | 3 | 1 | 0, 1, 2, 3, 4, actions, blueprint-author, facet-market-mcp, fleet-architect | — | folded |
| invest-team-grader | fleet | 2 | 0 | 0, 1, 2, fd-quant, fleet, fleet-architect | quant-compute-core@^1 | entry |
| invest-team-grader-roles | fleet | 2 | 0 | 0, 1, 2, fd-quant, fleet, fleet-architect | quant-compute-core@^1 | folded |

## 判定

唯一 entry 为 `invest-team-grader`；`invest-team-forge` 属跨域铸造流水线，上收 `fleet-forging@^1` 后与其双胞胎一起折叠。

## 改动

更新 `invest.json`（及别名 `invest-forging.json`）；`apply --write` 为 `invest-team-forge` 写 `supersededBy=invest-team-grader` + `paradigm`；`invest-team-forge` 补 `fleet-forging@^1`。

## 未闭合

无待上收包；`fleet-forging` 已落盘并单测通过，线上发布走注册表通道。
