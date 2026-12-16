# 设计：add-wave-close-liveness

## Context

`closeWave` 的 force 分支无条件强关，DB 状态只反映"有没有非终态卡"，不反映"有没有 runner 还活着"。`settle incomplete` 后 runner 进程可能仍在写文件，此时 force-close 会让下一轮 drive 把同一张卡派给新 lane。

## Goals

- force-close 前检查 wave 内每个 change 的 runner 进程是否存活
- 存活时拒绝强关（除非显式覆盖）
- 不杀进程、不 close session——只判"该不该关"

## Decisions

1. **活性检查用 `pgrep -f`**：与 `tide-inspect.mjs` 的 `runnerAliveFor` 一致——`pgrep -f "tide-run-backlog\\.mjs --changes <changeId>( |$)"`。
2. **失败开放**：`pgrep` 不可用（缺 pgrep、权限不足）→ 视为"判不出"→ 不阻止关闭（fail-open，liveness 检查不能成为 wave 无法关闭的死锁）。
3. **错误码分离**：`WAVE_CLOSE_RUNNER_ALIVE`（有存活 runner）≠ `WAVE_CLOSE_REFUSED`（有非终态卡）。调用者可据此区分。
4. **只检查非终态卡的 change_id**：已终态的卡（done/failed/cancelled）不检查——它们的 runner 已经退出了。

## Risks

- `pgrep` 在容器/受限环境可能不可用 → fail-open 保证 wave 仍可关闭。
- 误报（pgrep 匹配到无关进程）→ 使用精确模式 `tide-run-backlog\\.mjs --changes <changeId>( |$)`。

## Migration

- 无存量数据迁移。`WAVE_CLOSE_RUNNER_ALIVE` 是新错误码，旧调用方不感知。