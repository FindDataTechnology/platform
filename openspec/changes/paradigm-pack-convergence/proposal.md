---
stories: [us-paradigm-pack-convergence]
---

# paradigm-pack-convergence — 把「每域一个通用智能体」做成可执行的范式机

## Stories

- `us-paradigm-pack-convergence` — 跨域的范式调整（pack 收敛 / 能力上收 / 双胞胎折叠）不再逐包手改，而是由「定义 + 纯函数判定 + 确定性迁移 + 棘轮闸」四件套执行，判定权按域切给并行会话（`product-blueprints/ability-layer.yaml` v15）

## 为什么

73 个 pack 分布在 19 个目录、21 个域标签里，ERP 一个域 19 个包、投研 4 个包里有 2 对是同一方案的
双胞胎。要按「每域一个通用智能体 + ability 按需挂」收敛，手改有三个必然后果：漏、判据不一致、
清理完第二天又被新提交长回来。系统 24 小时在迭代，所以需要一个能反复跑的范式机，而不是一次性清理脚本。

## 做什么

1. **范式定义**：`config/paradigms/solution-pack-consolidation.json` —— 目标形态、business/platform 域清单、P0–P5、每域配额、波次。
2. **判定纯函数**：`scripts/paradigm-migrate.mjs` 的 `judge()`，一个 pack 的结论不依赖处理顺序（多路并行下结论一致）。
3. **判定权下放**：`config/paradigm-directories/<范式>/<域>.json`，每域一个文件、一路会话认领一个，互不改写。
4. **确定性迁移**：`apply` 折叠标记（幂等改值、保持原缩进）、`fix` 把 `"id@^1"` 归一为 `{id, range}`；需要定调的一律判 `needs-ability` 不动手。
5. **闸与棘轮**：`lint`（P0–P5 + `--baseline` 棘轮）、`verify`（内核校验器）、`scripts/paradigm-gate.sh`（本机定期入口）、CI 跑 self-test + 夹具端到端。
6. **派活**：`plan --wave wave1` 按域切波次，每域一路，带隔离约束与验收命令。

## 不做什么

- 不替人决定每个域的 entry（8 个未决策域留给波次会话，闸只报 P0 warn + 临时结论）。
- 不改线上注册表的 pack 定义（fleet-packs 73 包与注册表 49 包不是同一份数据，另案）。
- 不动 `commitment/*` 的 version 标签语义（非 semver 5 包，属产品决定，脚本不替人改）。
- 不做对外口径/公开进度页（用户明确本期不做，交专门宣传智能体线）。
