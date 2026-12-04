# Tasks

## 1. StatusKind 扩到六种

- [ ] 1.1 `web/src/lib/statusTokens.ts`：`StatusKind` 增 `"unknown"`；`STATUS_TOKENS` 与 `STATUS_KINDS` 同步（`unknown` 映射 `--status-unknown`）。
- [ ] 1.2 `asStatusKind()` 兜底由 `neutral` 改 `unknown`；显式已知状态词照旧（running/active→running 等）；新增 `unknown/stale/unavailable/undetermined` → `unknown`。
- [ ] 1.3 `statusToken()` 的未知兜底改 `unknown`（与 `asStatusKind` 一致）。

## 2. 呈现

- [ ] 2.1 主题层 `--status-unknown`：与 neutral 可区分（如空心/虚线点 + 中性「未定」色，derived 自既有 token，不新增硬编码 hex）。中性色不得与 failed 红混淆。
- [ ] 2.2 `web/src/components/ui/status-pill.tsx` 增 `PILL.unknown`；`unknown` 默认 label 取 `state.unknown`（「状态未知」，五语）。
- [ ] 2.3 `web/src/components/settings/CredentialDoors.tsx:55` `unknown: "neutral"` → `"unknown"`；全仓 `grep` 其它「未知→neutral」显式映射一并改。

## 3. 一致性门

- [ ] 3.1 `scripts/design-lint.mjs` 增规则：MUST NOT 将未知状态映射为 `neutral`/自造色（检测 `unknown: "neutral"`、`?? "neutral"` 用于未知兜底等）；入基线棘轮。
- [ ] 3.2 `scripts/test-design-lint.mjs` 补命中/基线收紧用例。

## 4. 验收

- [ ] 4.1 单测：`asStatusKind(null)`、`asStatusKind("weird")` → `unknown`；`asStatusKind("running")` → `running`；`StatusPill` 对 unknown 渲染 label「状态未知」。
- [ ] 4.2 真机 ego：万星控制台「状态未知」条目徽标与普通 neutral 条目**肉眼可辨**（截图对比亮/暗两种主题）。
- [ ] 4.3 负例：读到且正常 → neutral（非 unknown），二者不混。
- [ ] 4.4 回归：既有 running/paused/failed/waiting 色不变；design-lint 全绿；五语键齐。