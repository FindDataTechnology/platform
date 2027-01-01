# 跨境电商域收敛：合规分流 entry + 四支子舰队折叠（2027-01-02）

## 现状

- 扫描前：{'entry': 1, 'needs-ability': 4}；扫描后：{'entry': 1, 'folded': 4}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| compliance-triage-fleet | fleet | 3 | 1 | 0, 1, 2, 3 | artifact-building@^1 | entry |
| crossborder-recon-roles | facet | 3 | 1 | 0, 1, fd-erp-ledger-mcp | — | folded |
| crossborder-watch-roles | fleet | 4 | 4 | 0, 1, 2, 3 | artifact-building@^1 | folded |
| industry-monitor-fleet | fleet | 3 | 1 | 0, 1, 2, 3 | artifact-building@^1 | folded |
| logistics-watch-fleet | fleet | 3 | 1 | 0, 1, 2 | artifact-building@^1 | folded |

## 判定

唯一 entry 为 `compliance-triage-fleet`（已声明 `artifact-building@^1`）；对账、行业监测、物流值守与岗位包折叠到 entry，能力分别由 `erp-ledger-core@^1` / `industry-chain-analysis@^1` / `policy-transmission-analysis@^1` / `artifact-building@^1` 承接。

## 改动

写 `crossborder.json`；`apply --write` 折叠 4 个包。

## 未闭合

无待上收包；crossborder 域 active=1。
