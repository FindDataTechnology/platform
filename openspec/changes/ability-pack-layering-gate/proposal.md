---
stories: [us-ability-pack-layering]
---

# ability-pack-layering-gate — pack 只当解决方案，能力收进 Ability 层，回退由闸拦

## Stories

- `us-ability-pack-layering` — 领域解决方案只声明 `uses.abilities`、能力上收到 Ability 层；编排型方案未声明能力引用、混装包无拆分计划、同一 skill 跨包各存一份、声明了不存在的 ability，这四类回退必须被静态闸当场判出（`product-blueprints/ability-layer.yaml` v8）

## 为什么

`ability-layer.yaml` 的 O1–O7 已经把 ability 定义成可版本化、可注册、可灰度、可导入的对象，O6 还明写"回写 pack abilityRefs"。
但 pack 侧没有一条规则迫使这件事发生：注册表里 49 个 pack 中，15 个编排型、8 个单职责工具包、26 个混装包，
绝大多数仍在 manifest 里内嵌 skills 而不声明 `uses.abilities`；同一个技能名在多份包里各存一份（266 个 skill 条目去重后 253）。
结果是每加一个领域就多出几十个互不知情的包，能力升级要改 N 个包，没人能说清某个方案到底挂了什么。

这不是数量问题（"每域保留 N 个 pack"治不了它），是结构问题：能力必须只存在于 Ability 层，pack 只能是"选择 + 编排"。
所以这个 change 交付的不是清理动作，而是一道**会持续生效的判据**：结构一旦回退，闸就红。

## 做什么

1. **分层判据（可执行，不是文档）**：`scripts/lint-pack-ability-layering.py`
   - `classify()`：`team.state=present` 或 `badge=blueprint` → solution；`toolkit` 且 skill ≤ 2 → 单职责 ability；其余 → bundle（混装）。
   - **R1**：solution 未声明 `uses.abilities` → `fail`（不允许用内嵌 skills 顶替）。
   - **R2**：bundle 的 skill 数 > 3 → `warn`，要求拆分或退役计划。
   - **R3**：同一 skill 名出现在两个以上包里 → `warn`，应上收到 Ability 层。
   - **R4**：solution 声明的 ability 在能力目录里解析不到 → `fail`；**没有能力目录 → `unknown`，不算通过**。
   - 退出码只由 `fail` 决定；`unknown` 不改写为 0。
2. **离线可自检**：`--self-test` 六个样本（合规 solution / 内嵌 skills 的 solution / 超阈值混装 / 跨包重复 skill / 悬空引用 / 无目录）各自命中预期规则。
3. **可接能力目录**：`--ability-source <url|json>` 接 `/api/abilities`（或导出的能力清单）做 R4 真解析；也可回放 `--packs-fixture` 离线包体。
4. **基线证据落盘**：对线上注册表跑一次，产出 `docs/ability-portfolio/ability-layering-lint-<date>.{md,json}`，把当前三类分布与违规数固定成可比基线。

## 不做什么

- 不自动改包、不自动拆包、不自动退役：闸只判，处置由 solution 侧改动完成（拆混装、上收 skill、补 `uses.abilities`）。
- 不手改蓝图为 `verified`：story 保持 `draft`，等闸进 CI 并连续跑绿后按证据置位。
- 不对接对外口径/公开进度页（由对外宣传侧承担）。
