# facet-own-repo — spec delta

## Purpose

**facet 服务本体**（facet/ 34 个模块 + facet/web 45 个 tsx，入口 index.js 859 行） 住在 paas 私有仓里，没有自己的仓——用户判断：方向反了。 双向耦合对称纠缠：**facet→paas 根 46 处**（lib 22 / server 17 / gateway 15 / scripts 3 / 根 db.js+paths.js+registry-bridge.

## ADDED Requirements

### Requirement: facet is the product with its own repository; paas is one implementation

facet 本体（服务 + web + 包）SHALL 拥有独立公开仓 `FindDataTechnology/facet`，
自有出片通道与 CI。paas 作为实现 MUST 经 facet 的包或 HTTP API 消费，不得与
facet 互相以相对路径 import 源码根。过渡期 paas 仓保留 facet/ 目录并以镜像
脚本单向推送；镜像 MUST 幂等且不含 paas 面文件。

#### Scenario: facet imports no paas source root

- **GIVEN** facet 侧模块清单（index.js / tide-*-routes / board-dispatch …）
- **WHEN** grep 对 paas 根的相对 import（`../lib/` `../server/`）
- **THEN** 零命中（共享面经 packages/facet-runtime 或 facet-market 包）

#### Scenario: the mirror is idempotent and scoped

- **GIVEN** split-facet-repo 镜像脚本
- **WHEN** 连跑两次
- **THEN** 第二次零 diff；导出清单只含 facet/**、packages/facet-*/**、facet-image.yml

#### Scenario: facet repo CI is real

- **GIVEN** FindDataTechnology/facet 仓收到镜像推送
- **WHEN** facet-image workflow 触发
- **THEN** run 结论为 success（gh api 真查，非本地自述）
