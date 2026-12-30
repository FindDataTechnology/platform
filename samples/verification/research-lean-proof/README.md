# research-lean-proof — 科研方向真引擎样板

把「科研」这个方向压缩成一个可跑的东西：**命题交给真实定理证明器（Lean 4 内核）检查，结论不取退出码，取公理闭包。**

## 为什么不能只看退出码

`lean file.lean` 退出码为 0 只说明**文件编过了**。下面这条假命题照样编过：

```lean
theorem bad_two_plus_two : 2 + 2 = 5 := by sorry
```

Lean 对 `sorry` 只给 warning，不报错。于是「编过」被当成「证完」，整个校验链在这里断掉。
所以本样板的判据是第二道门：逐条 `#print axioms` 复核公理闭包，白名单只有 Lean 核心三条
`{propext, Classical.choice, Quot.sound}`，出现 `sorryAx` 或任何自带 axiom 一律 `fail`。

## 三态（实测）

| 场景 | 文件 | 输出 | 退出码 |
| --- | --- | --- | --- |
| 三条命题内核接受且闭包干净 | `proof.lean` | `pass axiom_free_theorems (axiom_closure_clean: 3/3 ...)` | 0 |
| 假命题用 `sorry` 蒙过 | `proof-sorry.lean` | `fail ... (sorry_used: bad_two_plus_two -> [sorryAx])` | 1 |
| 假命题老实去证 | `proof-wrong.lean` | `fail ... (kernel_rejected: ...)` | 1 |
| 机器上没有 Lean | 任意 | `undetermined ... (no_verifier: ...)` | 1 |

`undetermined` 永远不等于 `pass`：没有引擎就没验过，这是硬语义。

## 跑法

```bash
# 有引擎（本机 lean 在 PATH，或用 LEAN_BIN 指过去）
LEAN_BIN=/path/to/lean node samples/verification/research-lean-proof/check.mjs
node samples/verification/research-lean-proof/check.mjs proof-sorry.lean

# 整条探针（三态 + 反例），带引擎的机器上加 --require-engine
node scripts/probe-verification-sample-lean.mjs --scenario acc-us-vs-sample-real-engine-2 --require-engine
```

样板本身是零配置的：`node scripts/ability-init.mjs --template research-lean-proof --out /tmp/x --self-check` 可以直接长出同构工程。

## 跨机实测记录

- **Windows admin（tailnet 内网节点，地址脱敏）**：Lean 4.37.1（`lean-4.37.1-windows.tar.zst`，688,151,277 B，官方 release，经 gh-proxy 下载），装在
  `C:\Users\chengsi\vs-bundle\lean\lean-4.37.1-windows\bin\lean.exe`。三态全部按上表复现。
- **macOS（本机）**：没有 Lean，`check.mjs` 返回 `undetermined no_verifier`，探针返回 `env_gated` 退出 3 —— 环境受限必须显式，不能装作验过。

## 边界（不要越界使用）

- 只覆盖「命题能被内核独立复核」的部分。科研里大量结论是统计性的，那类要走统计复算契约，不是这个样板。
- 接入 Mathlib 或自定义 axiom 时，白名单必须逐条登记并说明理由，不得整体放宽；否则第二道门形同虚设。
- 这里不建证明搜索、不生成证明，只做**校验侧**：证明可以由人写、由 AI 生成，但必须过这道门。
