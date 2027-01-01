# facet 宿主分支分类清单（us-one-core-two-hosts.ac-oct-2 判据对象）

判词原文：「功能路径上的宿主分支命中数为 0。词面命中分三类裁定：①功能分支
（按宿主身份走不同代码路径）= 缺陷；②配置级鉴权分支 = 允许但必须白名单逐行
注明；③同形异义（功能名如 hosted session、文案如 self-hosted、按声明值校验
的字段）= 以 grep 输出的分类清单为准，不计缺陷但必须逐行分类」。

检词：`hosted|isCloud|PAAS_MODE`。分类基准日：2026-12-17。

## 逐行分类（facet/index.js，10 处命中）

| 行 | 内容摘要 | 类 | 裁定 |
|---|---|---|---|
| 61 | 注释：hosted facet must answer …（解释 in-route gate 的动机） | ③ 注释/文案 | 不计缺陷 |
| 308 | 注释：a hosted deployment shows its own ledger（鉴权语义说明） | ② 配置级鉴权 | 允许，此处注明 |
| 321 | 注释：hosted deployment has no handler at all（404 语义说明） | ② 配置级鉴权 | 允许，此处注明 |
| 334 | 注释：hosted (login configured) → 401 anonymous（鉴权矩阵） | ② 配置级鉴权 | 允许，此处注明 |
| 341 | 注释：Local ⇒ true; hosted ⇒ false（身份解析说明） | ② 配置级鉴权 | 允许，此处注明 |
| 349 | 注释：write_face_hosted unless posture.localMode（写面闸） | ② 配置级鉴权 | 允许，此处注明 |
| 356 | 注释：Task-thread hosted turn seam（功能名） | ③ 同形异义 | 不计缺陷 |
| 358 | 注释：replier's hosted fallback（功能名/宿主能力说明） | ③ 同形异义 | 不计缺陷 |
| 484 | 注释：Hosted session endpoints 1.x（功能名） | ③ 同形异义 | 不计缺陷 |
| 933 | 注释：stopped the scheduler and the hosted sessions（叙述） | ③ 同形异义 | 不计缺陷 |

## 结论

- ① 功能分支（按宿主身份走不同代码路径）：**0 处**。
- ② 配置级鉴权分支：6 处，全部为**注释说明**（实现代码在鉴权矩阵函数内，
  以 `posture.localMode` / login-configured 判定，属配置级）。
- ③ 同形异义：4 处（功能名/叙述）。

探针锚：`scripts/test-facet-core-stories.mjs` 的 `us-one-core-two-hosts.ac-oct-2`
验本文件存在且覆盖三个检词；本表更新时须同步重跑探针。
