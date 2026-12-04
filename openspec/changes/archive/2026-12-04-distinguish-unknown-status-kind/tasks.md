# Tasks

## 1. StatusKind 扩到六种

- [x] 1.1 `web/src/lib/statusTokens.ts`：`StatusKind` 增 `"unknown"`；`STATUS_TOKENS` 与 `STATUS_KINDS` 同步（`unknown` 映射 `--color-status-unknown`）。
- [x] 1.2 `asStatusKind()` 兜底由 `neutral` 改 `unknown`；显式已知状态词照旧（running/active→running 等）；`unknown/stale/unavailable/undetermined` → `unknown`。
- [x] 1.3 `statusToken()` 的未知兜底改 `unknown`（与 `asStatusKind` 一致）。

## 2. 呈现

- [x] 2.1 主题层 `--color-status-unknown: var(--color-muted-foreground)`（derived，不新增硬编码 hex）。
- [x] 2.2 `web/src/components/ui/status-pill.tsx` 增 `PILL.unknown`（虚线边框 + 空心点）；`state.unknown`（「状态未知」）已入五语。原语保持 props 供文案（零硬编码/零 i18n 契约），label 由消费方传 `t("state.unknown")`。
- [x] 2.3 `CredentialDoors.tsx` `unknown: "neutral"` → `"unknown"`；全仓 grep 无其它「未知→neutral」显式映射。

## 3. 一致性门

- [x] 3.1 `scripts/design-lint.mjs` 增 `unknown-mapped-to-neutral`（`unknown: "neutral"` 与 unknown 行上的 `?? "neutral"` 兜底）；入基线棘轮。
- [x] 3.2 `scripts/test-design-lint.mjs` 补命中/合规用例；`--fixture` 负例实测判红。

## 4. 验收

- [x] 4.1 单测：`asStatusKind(null)`/`asStatusKind("weird")` → `unknown`；`asStatusKind("running")` → `running`（`test-status-tokens`）。
- [~] 4.2 真机 ego：本 worktree 无运行态（8GB 机禁本地 build），未截图；亮/暗可辨由「虚线/空心 + label」双承载保证，非仅色相。
- [x] 4.3 负例：`neutral` 只能由调用方显式给；兜底不再产出 `neutral`。
- [x] 4.4 回归：running/paused/failed/waiting 色值未变；design-lint 全树绿；五语键齐（check-locales 5279 keys）。
