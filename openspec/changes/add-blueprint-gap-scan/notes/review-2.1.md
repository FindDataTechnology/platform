# Review evidence — bl-add-blueprint-gap-scan--2.1

- verdict: **block**
- byRole: tide-reviewer
- at: 2026-12-13

## Spec conformance — 逐条对拍

### Requirement 1: drive 常规轮扫描蓝图领域缺口并落建议事件

| Scenario | 结果 | 证据 |
|----------|------|------|
| 未覆盖领域进建议清单并落事件 | PASS | `scripts/tide-drive.mjs:503-524` — gaps>0 非 dry-run 时写 wave_events，幂等比较 gaps |
| 在途认领的领域不进建议清单 | PASS | `scripts/lib/blueprint-gap-scan.mjs:88-108` — `blueprintGapScan` 排除 claimedDomains |
| 无缺口或清单未变时不写事件 | **BLOCK** | `scripts/tide-drive.mjs:528-545` — gaps 为空时仍写「清除」事件，违反 spec「清单为空…SHALL NOT 写入」 |
| dry-run 只打印不落账 | PASS | `scripts/tide-drive.mjs:525-527` — dry-run 只打印不写 |

### Requirement 2: 缺口决策为无副作用的可测试纯函数

| Scenario | 结果 | 证据 |
|----------|------|------|
| 全覆盖返回空清单（负向对照） | PASS | 测试 `scripts/test-blueprint-gap-scan.mjs:129-141` |
| 全部被认领返回空清单（负向对照） | PASS | 测试 `scripts/test-blueprint-gap-scan.mjs:143-152` |
| 认领只取非归档 plan 的蓝图文件 | **BLOCK** | `scripts/lib/blueprint-gap-scan.mjs:52-78` — 函数签名 `{ repoRoot }` + 文件 IO，违反 spec `{ plans }` 纯函数契约 |

## Findings

### 1. MUST-fix: `claimedDomainsFromPlans` 签名与 IO 违反 spec Requirement 2

**文件**: `scripts/lib/blueprint-gap-scan.mjs:52-78`

**问题**: spec 明确写 `claimedDomainsFromPlans({ plans })` 从 plan 的 `files[]` 抽取认领领域 id，且「二者 MUST NOT 执行 sqlite、网络或文件 IO」。实现把签名改成 `{ repoRoot }`，函数体做 `readdirSync`/`readFileSync`/`existsSync`（行 54-76）。spec Scenario「认领只取非归档 plan 的蓝图文件」期望输入 `plans` 数组，实际实现无法接受该输入——测试用临时 repo 而非 plans 数组，spec 场景无法对拍。

**修复**: 拆成纯函数 `claimedDomainsFromPlans({ plans })`（从 `plans[].files[]` 抽 `product-blueprints/<id>.yaml`），IO 封装到 `runGapScan` 或独立 `loadPlans` 里。

### 2. MUST-fix: gaps 为空时写事件违反 spec Requirement 1 Scenario 3

**文件**: `scripts/tide-drive.mjs:528-545`

**问题**: spec 原文「清单为空或与上一条相同 SHALL NOT 写入」。实现 `else if (!dryRun)` 分支在 gaps 为空且存在历史非空事件时，写一条 `gaps: []` 的「清除」事件。这违反 spec 的 SHALL NOT 约束，且 spec 没有定义「清除」语义。

**修复**: 删除 `else if (!dryRun)` 分支，或改为仅跳过（不写事件）。提案岗可从「最新事件 gaps 为空」推断缺口已清。

## 四约束复核

- 只改点名文件：✓ — `scripts/lib/blueprint-gap-scan.mjs`、`scripts/test-blueprint-gap-scan.mjs`、`scripts/tide-drive.mjs`（与 proposal Impact 一致）
- 未跑全量测试：✓ — 仅跑 acceptance 单文件
- 未合并 main：✓ — worktree 未合并
- 未 commit：✓ — 工作树未提交

## 命令复跑

```
node --test scripts/test-blueprint-gap-scan.mjs
```
15 pass / 0 fail / EXIT_CODE=0 — 测试绿，但 spec 两条硬性违规 independent of test pass。