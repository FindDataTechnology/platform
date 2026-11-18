## 1. 契约补齐（本变更的主要交付）

- [x] 1.1 把 `memory-distiller` 的兜底扫描发现面从「无观测的人根」改为「全部根族经页索引发现」，并补两句约束：发现不得依赖观测流存在、排队门限不得只看观测。verify：`openspec show memory-distiller --type spec` 能看到新句，且 `openspec validate harden-fallback-discovery --strict` 通过
  - 2026-11-11 完成：delta 里把「对无观测的**人根**」改为「**对全部根族**（`d-` 包根与 `u-` 人根）一视同仁」，并补两句约束（发现不得依赖观测流存在；排队门限不得只看观测）。`openspec validate harden-fallback-discovery --strict` → valid。
- [x] 1.2 新增两个场景：「只有 note/handoff 的包根也会被发现」「扣住之后有后续重试来源」。verify：两场景在 delta 与合并后的主 spec 中均存在，且每个都带 `#### Scenario:` 四段式与 WHEN/THEN
  - 2026-11-11 完成：新增场景 `只有 note/handoff 的包根也会被发现` 与 `扣住之后有后续重试来源`，均为 `#### Scenario:` 四段式 + WHEN/THEN。

## 2. 契约与实现对齐（代码已在 `802eb42`）

- [x] 2.1 核对 `fallbackScan()` 的发现面确实对所有根族并入 `distinctProjects()`，不是只有 u-根分支。verify：`grep -n "distinctProjects()) projects.add" src/distill-scheduler.ts` 命中，且不在 `if (rootKey.startsWith("u-"))` 分支内
  - 2026-11-11 核对：`src/distill-scheduler.ts:361` 的 `for (const p of root.db.distinctProjects()) projects.add(p);` 位于 `if (rootKey.startsWith("u-"))`（相对行 31）**之前**，即发现面对两族都生效，不是 u-根专属。
- [x] 2.2 核对包根排队门限含 `noteLag || handoffLag`。verify：读该函数体，门限表达式为 `lag >= FALLBACK_CURSOR_LAG || noteLag || handoffLag`；单测 `d-root: a held batch is attempted again within 30 minutes` 绿
  - 2026-11-11 核对：`src/distill-scheduler.ts:385` 的包根门限为 `if (lag >= FALLBACK_CURSOR_LAG || noteLag || handoffLag) queue();`，与 u-根对称；单测 `d-root: a held batch is attempted again within 30 minutes` 绿。
- [x] 2.3 核对 hold 之后的重试来源确实存在（不是绕过退避的忙等）。verify：单测断言「第二轮 drain 会再次调用引擎」，且 `distillOne` 开头的 `next_attempt_at > now` 早退仍在
  - 2026-11-11 核对：`src/distill-scheduler.ts:404` 的 `if (state && state.next_attempt_at > this.now()) return;` 仍在，说明 hold 后的重试走「退避 → 兜底扫描重新入 pending」而非绕过退避的忙等；单测断言第二轮 drain 会再次调用引擎。

## 3. 收尾

- [x] 3.1 全量测试与 leak-check 通过。verify：`npm test` 全绿（基线 205），`node scripts/leak-check.mjs` 退出码 0（且不接管道）
  - 2026-11-11 复跑：`npm test` 205 passed / 0 failed；`node scripts/leak-check.mjs` exit=0（138 files, 0 hits；特意不接管道以免吃掉退出码）。
- [x] 3.2 归档前 `openspec validate harden-fallback-discovery --strict` 通过。verify：退出码 0
  - 2026-11-11：`openspec validate harden-fallback-discovery --strict` → valid，exit=0。
- [x] 3.3 （2026-11-19 实测：verify 通过）归档：`openspec archive harden-fallback-discovery --yes` 后主 spec 的发现面表述已更新。verify：`grep -c "对全部根族" openspec/specs/memory-distiller/spec.md` ≥1
