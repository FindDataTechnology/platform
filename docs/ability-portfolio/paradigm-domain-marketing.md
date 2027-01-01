# 营销/内容域收敛：官网内容 entry + 旧壳包折叠（2027-01-02）

## 现状

- 扫描前：{'keep-asset': 3, 'needs-ability': 2, 'entry': 1}；扫描后：{'folded': 4, 'keep-asset': 1, 'entry': 1}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| content-production-fleet | fleet | 0 | 10 | 0, 1 | — | folded |
| content-production-roles | facet | 7 | 10 | 0, 1, fd-erp-ledger-mcp, vaas-wanxing | artifact-building@^1, content-studio-artifacts@^1 | folded |
| content-studio | marketing | 0 | 1 | 0 | — | keep-asset |
| official-site-content-fleet | fleet | 5 | 6 | 0, 1, 2, 3, fd-erp-ledger-mcp | artifact-building@^1 | entry |
| video-studio-fleet | fleet | 0 | 6 | 0, 1 | — | folded |
| video-studio-roles | facet | 7 | 5 | 0, 1, fd-erp-ledger-mcp, vaas-wanxing | artifact-building@^1, video-production@^1 | folded |

## 判定

唯一 entry 为 `official-site-content-fleet`（四岗链 + 发布闸）；`content-production-fleet` / `video-studio-fleet` 是 0 岗位壳包、其 `-roles` 是岗位预设，四包折叠到 entry；`content-studio` 作为内容资产保留。物料/视频能力分别上收 `content-studio-artifacts@^1` / `video-production@^1`。

## 改动

写 `marketing.json`；`apply --write` 折叠 4 个包；`fix --write` 归一引用；`content-production-roles` / `video-studio-roles` 补 `artifact-building@^1` 与各自物料/视频 ability 声明。

## 未闭合

无待上收包；营销域 active=2（entry + content-studio 资产）。
