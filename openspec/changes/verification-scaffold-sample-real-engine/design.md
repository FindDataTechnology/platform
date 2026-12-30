# Design：真引擎样板

## 共同结构

两个样板是同一个骨架的两次实例化：**引擎给出的读数/判词 → 折成三态 → 检查它是不自证**。差异只在证据形态。

| 方向 | 引擎 | 证据形态 | 指标 | 误差界来源 |
|---|---|---|---|---|
| 硬件 | ngspice（SPICE3f5 血统） | `wrdata` 导出的 `freq re im`，取 1 kHz 一行 | `gain_db` | 读数分辨率 0.02 dB（未含模型不确定性，接真实设计时必须加上，INV-2） |
| 科研 | Lean 4 内核 | 逐条 `#print axioms` 的公理闭包 | `axiom_free_theorems`（计数） | 0（计数指标，不设容差） |

## 科研方向为什么要两道门

`lean file.lean` 退出 0 只代表**文件编过**。`by sorry` 让假命题照常编过，只在闭包里留 `sorryAx`。
所以判据顺序固定：

1. 内核门：退出码非 0 → `fail kernel_rejected`（带首条 error 行）
2. 闭包门：每条命题的 `#print axioms` 必须 ⊆ `{propext, Classical.choice, Quot.sound}`，否则 `fail sorry_used / axiom_out_of_whitelist`
3. 拿不到闭包 → `undetermined missing_evidence`，不给 pass

期望命题清单**从源码里的 `#print axioms X` 直接提取**，样板不维护第二份名单：加一条命题只需加一行 `#print axioms`，不会被漏检。

## 为什么 `#print axioms` 而不是 grep `sorry`

grep 源码找 `sorry` 会漏（`admit`、自定义 axiom、宏展开、`native_decide` 引入的可信边界都不同）。
`#print axioms` 是内核自己算出的传递闭包，是唯一不靠我们猜测的答案。

## 跨机口径

- 无引擎：默认退出 3（`env_gated`），CI 能看见环境受限；`--allow-env-gated` 才记为 gate-ok，但输出仍是 `env_gated`，绝不写成 `pass`。
- 有引擎：`--require-engine` 走全量断言，任何一条不成立即失败。

## 反例设计（INV-1：先有 falsifier 再有 prover）

每个方向都带「必须先失败」的反例：

- 硬件：把 `R=1k` 改成 `R=2k`，读数必须跌到 −4.11 dB 并 `fail out_of_tolerance` —— 顺带证明读数来自本次仿真，不是复用上一轮文件。
- 科研：`proof-sorry.lean`（假命题 + sorry，编过但闭包脏）与 `proof-wrong.lean`（假命题老实证，内核拒绝）必须都 `fail`。

## 兼容与迁移

两个 `check.mjs` 都不 import 内核；接了内核只需要替换判定入口，证据格式不变。
引擎版本必须写进 README 与 `cross-machine-evidence.md`，升级引擎要重跑三态。
