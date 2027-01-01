# 承诺协议资产域收敛：5 个协议资产保留（2027-01-02）

## 现状

- 扫描前：{'keep-asset': 5}；扫描后：{'keep-asset': 5}。
- 包事实（id / category / 岗位数 / 技能数 / 工具面 / abilityRefs / 最终判定）：

| pack | category | agents | skills | servers | abilityRefs | verdict |
|---|---|---|---|---|---|---|
| commitment-market-owner | commitment | 0 | 5 | 0, 1, 2, 3, 4, 5 | artifact-building@^1 | keep-asset |
| commitment-market-seeker | commitment | 0 | 6 | 0, 1, 2, 3, 4, 5, 6 | artifact-building@^1 | keep-asset |
| commitment-protocol | commitment | 0 | 1 | — | — | keep-asset |
| liability-protocol | commitment | 0 | 1 | — | — | keep-asset |
| verdict-protocol | commitment | 0 | 1 | — | — | keep-asset |

## 判定

commitment 是协议/裁决资产域：5 个包均为 0 岗位资产（市场 owner/seeker + protocol/liability/verdict 协议），无候选 fleet entry；不强行造 entry，按资产面保留。

## 改动

写 `commitment.json`（entry=null，keepAsset 5）；把 5 个包的 `version: "2"` 收敛为 semver `"2.0.0"`，`validatePackManifest` 残留错误清零。

## 未闭合

无待上收包；协议资产层保持 5 个 keep-asset。
