# 验证脚手架 v1 快速上手

一句话：**生成侧已由 AI 承担，我们只做“校验侧”的脚手架**——把行业里已有的可执行校验基准接成 ability，用判定核出三态结论，用标注说明它有多可信。

## 四步跑完一个领域

```bash
# 0. 四问扫描：这个领域现在能不能做
node scripts/verification-scan.mjs --spec domain-spec.yaml
#    Q1 有没有可执行校验器 / Q2 覆盖到哪 / Q3 单次成本 / Q4 目标能否降成可测指标
#    结论 blocked 时 exit 3，并列出待签的指标契约字段

# 1. 拿样板起一个 ability（不懂结构也能改）
node scripts/ability-init.mjs --template fan-axial --out ./my-ability --self-check
#    第二领域样板（游戏逐 tick 回放）：--template game-tick-replay
#    真引擎样板（一阶 RC + ngspice，需自备引擎）：--template hardware-rc-filter
#    真引擎样板（Lean 4 内核 + 公理闭包复核，需自备引擎）：--template research-lean-proof
#    真引擎样板（HL7 CQL + cql-execution 官方参考实现，需就地 npm install）：--template health-screening-age

# 2. 改 metrics.yaml：metric / unit / tolerance / owner 四项必须由人签
#    再改 sample.csv（真实测量行），check.mjs 保持自包含

# 3. 判定：三态，undetermined 永不等于 pass
node -e "import('./lib/verification-kernel.js').then(k=>console.log(k.evaluate({target:1200,tolerance:0.05,observed:[{value:1180,bound:20}]})))"
```

## 五种件

| 件 | 作用 | 现状 |
|---|---|---|
| 判定核 `lib/verification-kernel.js` | 五步短路出 pass/fail/undetermined，组合取最弱环 | 已实现，2 场景验收 |
| ability manifest `lib/ability-manifest.js` + schema | 六槽必填；出现实现字段硬拒绝 | 已实现 |
| provider `lib/verification-providers/` | 五类平台件的内置实现，接口固定实现可换 | 已实现（memory/rbac/verifier/ontology/paradigm-runner） |
| 标签 `lib/ability-label.js` | ed25519 签名 + 最弱环组合；只做“可验”，不做“许可” | 已实现 |
| 领域扫描 `lib/verification-scan.js` | 四问 + 分层标注 L1/L2/L3 | 已实现 |
| 领域样板 `samples/verification/` | `fan-axial`（数值区间）/ `game-tick-replay`（逐 tick 回放）/ `hardware-rc-filter`（ngspice）/ `research-lean-proof`（Lean 4 内核 + 公理闭包）/ `health-screening-age`（HL7 CQL 官方参考实现） | 四方向齐备，均已一条命令起；三个真引擎样板在 Windows 机上跑出三态 |

## 三条不能破的规矩

1. **`undetermined` 不等于 `pass`**：证据缺失、校验器缺位、区间跨越边界，一律不算通过。
2. **父误差界不小于子件最大值**：组合只会让区间变宽，不会因为“合在一起”而变准。
3. **分发不受约束、只受标注**：任何件可发到 Market / GitHub / zip；未验件可以进组合，但组合按 weakest 记。

## 契约与细节

- `docs/verification/contracts.md`：D1–D8 跨包契约（接口先定、实现后填）
- `docs/verification/kernel.md`：判定顺序与 reason 枚举
- `docs/verification/ability-manifest.md`：六槽与六禁止字段、降级语义
- `product-blueprints/verification-scaffold.yaml`：九条故事与不变量 INV-1..8
- `docs/verification/cross-machine-evidence.md`：macOS / Windows 双机实测，含「编过 ≠ 证完」的 sorry 反例
- `docs/verification/domain-specs/`：游戏 / 硬件 / 健康 / 科研四个方向的四问 spec 与结论

模板里的 `samples/verification/keys/` 是 test-only 密钥，仅用于跑通签名校验，不要用于对外发布。

- `frontend-ci/README.md`：GitHub Actions 在真视口与 iOS/Android 模拟器上产出的前端 CI 证据索引（mobile-gates 深浅双跑、app-e2e 截图/录屏清单与复跑命令）；同目录 `tutorial.md`/`customer-view.json` 是自动生成的客户教程与投影。该目录由 `.github/workflows/frontend-evidence.yml` 产出 artifact、`scripts/frontend-ci-evidence-ingest.mjs` 自动回写，说明见 `docs/tide/frontend-ci-evidence.md`。
