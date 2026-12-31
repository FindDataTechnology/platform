# 硬件样板：一阶 RC 低通频响（真实 SPICE 引擎，L1）

用真实电路求解器 ngspice 跑 `deck.cir`，读回 1 kHz 处复增益换成 dB，再折三态。本产品不自建求解器（不自建物理引擎是硬约束）。

## 它校验什么

`R=1k, C=100n` 的一阶 RC 在 1 kHz 处的幅度响应应为 −1.444 dB（fc ≈ 1591.5 Hz）。判定用「读数 ± 分辨率」与「目标 ± 2%」两个区间的包含关系，而不是比一个点。

## 文件

| 文件 | 用途 |
|---|---|
| `deck.cir` | SPICE 算例：`.ac dec 10 10 100k` + `wrdata gain.txt v(out)` |
| `metrics.yaml` | 指标契约：metric / unit / tolerance / owner / resolution |
| `check.mjs` | 定位引擎 → 跑批处理 → 读 `gain.txt` → 三态判定 |
| `manifest.yaml` | 六槽声明，`grades: [L0, L1]` |

## 跑

```bash
# 引擎在 PATH 里
node check.mjs
# 引擎不在 PATH 里，显式指定
NGSPICE_BIN=/path/to/ngspice node check.mjs
```

## 三种结果都实测过（Windows 11 + ngspice 47）

| 输入 | 输出 | 退出码 |
|---|---|---|
| 原算例 | `pass gain_db (within_tolerance: measured -1.4451 dB +/-0.02, target -1.44 +/-0.029)` | 0 |
| `R=2k`（改变电路） | `fail gain_db (out_of_tolerance: measured -4.1147 dB ...)` | 1 |
| 引擎缺失 | `undetermined gain_db (no_verifier: 找不到 ngspice.exe，可设 NGSPICE_BIN 指定)` | 1 |

解析值与解析解一致：1 kHz 处理论 −1.4443 dB，实测 −1.4451 dB；`R=2k` 时理论 −4.112 dB，实测 −4.1147 dB。差距来自采样点与打印精度，不是判定误差。

## 边界（写清才不吹）

- **不打包引擎**：ngspice 由用户自备（官方 Windows 包 `ngspice-47_64.7z`，sha256 `59225971bd68cdd1199443649aa4615a9e6d684933f205ab49006a3942518f5a`，BSD-3-Clause）。没有引擎就只能 undetermined，这是有意的。
- **bound 只含读数分辨率**（0.02 dB），不含模型与器件参数不确定性。接真实设计时 bound 必须把后者算进去，否则违反「验证器误差必须小于被验证对象误差」。
- 只判这一个工作点；不做容差分析、蒙特卡洛或温漂，那些是用户在自己的算例里扩的。
- `ngspice -v` 在 Windows 上会进交互模式（不退出），所以 `check.mjs` 不用 `-v` 探活，直接跑批处理并按 `gain.txt` 是否产出判活。
