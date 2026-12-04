# Proposal

## Why

状态色/文案的「唯一载体」已存在——`web-design-system` 规定 `StatusKind`（`running/paused/failed/waiting/neutral`）+ `StatusPill` 是全站唯一状态色源，`asStatusKind()` 把任意服务端状态词归一到这五种。但归一里有个**吞并**：`unknown`/无法识别的状态一律落到 `neutral`——而 `neutral` 的视觉与「正常/无特别」**完全相同**。于是「状态不可得」与「状态正常」在 UI 上无法区分。

真机取证 / 代码取证（2026-12-04）：

- `web/src/lib/statusTokens.ts`：`statusToken()` 与 `asStatusKind()` 的兜底都是 `return "neutral"`；注释称「unknown degrades to neutral — display-side fail-open」。
- `web/src/components/settings/CredentialDoors.tsx:55` 显式 `unknown: "neutral"`。
- 万星控制台真机大量 agent 显示「状态未知（快照不可得）」（registry 读不到时），而同一 `StatusPill` 族里「neutral」也表示普通态——两者同灰，无法分清「这条只是普通」还是「这条状态读不到」。
- 这与 [[unify-degraded-source-state]] 同根：那个统一「取数面的不可得态」，这个统一「状态徽标的未知态」——两者都缺「未知 ≠ 正常」这一维。

后果：运维/主人看一屏状态徽标时，「读不到」被渲染成「没问题」，与假零、假未接是同一欺骗族（[[judge-domain-must-not-narrow-beneath-its-name]]）。

## What Changes

在 `web-design-system` 的 StatusKind 体系里补一个**独立**的 unknown kind，并让它与 neutral **视觉/语义可区分**：

1. **StatusKind 增 `unknown`**（六种：running/paused/failed/waiting/unknown/neutral）。语义：`unknown` = 状态不可得/快照过期/源未答；`neutral` = 读到了且没有特别状态。二者 MUST NOT 合并。
2. **`asStatusKind()` 兜底改 `unknown`**（不再是 `neutral`）：无法识别的状态 / `null` / `undefined` → `unknown`。真正「读到了、正常」由调用方显式给 `neutral`。`CredentialDoors` 等显式 `unknown: "neutral"` 一并改为 `unknown`。
3. **`unknown` 的呈现**：给一个区别于 neutral 的 `--status-unknown` 语义色（虚线/空心点 + 中性但「未定」的视觉，避免与 failed 红混淆），label 复用统一「状态未知」文案（五语）；`StatusPill` 支持。
4. **一致性门**：`scripts/design-lint.mjs` 增规则——MUST NOT 把未知状态显式映射到 `neutral` 或自造第六色，未知只能走 `unknown`；并入基线棘轮。

## Impact

- 能力：`web-design-system`（StatusKind 六种 + 状态色别名 + design-lint）。
- 文件：`web/src/lib/statusTokens.ts`（`StatusKind` 类型、`STATUS_TOKENS`、`STATUS_KINDS`、`asStatusKind` 兜底、`statusToken` 兜底）、`web/src/components/ui/status-pill.tsx`（`PILL.unknown`）、主题层（`--status-unknown` 色；若复用既有约定则从 `--muted`/虚线 derivation 取，不新增硬编码色）、`web/src/components/settings/CredentialDoors.tsx`（`unknown: "unknown"`）、locale（`state.unknown` 五语）、`scripts/design-lint.mjs` + baseline。
- 真源：不改服务端状态词；只改**前端归一与呈现**。既有 `neutral` 含义（读到且正常）保持；读到且正常的面显式传 `neutral`。
- 风险：中——StatusKind 是宽口径类型，加一个 kind 会波及所有 switch/映射。要回归：所有现有 StatusPill 仍渲染正确色；真正 normal 的仍是 neutral 灰；unknown 新色在三态/暗色下可辨（不靠色单表意，带 label）。
- 负例自证：传 `null`/`"weird_state"` → 渲染 `unknown`（带「状态未知」label + 空心/虚线视觉），**不**渲染成 neutral 的普通灰；传已知 `running` → 仍是绿。两者在暗色下也能区分。
- 与 [[unify-degraded-source-state]] 的关系：成对收口——「面级不可得态」+「徽标级未知态」，共同消除「读不到 = 正常」这一族。

## Non-goals

- 不新增第七色/不重排既有 `--status-running/paused/failed/waiting` 语义。
- 不改服务端任何状态编码。
