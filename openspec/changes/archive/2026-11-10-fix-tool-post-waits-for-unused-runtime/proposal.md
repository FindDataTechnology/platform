# fix-tool-post-waits-for-unused-runtime

## Why

`ctx.runCronJobTurn` 在**每一条**车道上都做了一次"续期后运行时就绪"等待：

```js
if (ctx.dshBridge?.isReady?.() !== true || ctx.dshBridge?.isRestarting?.() === true) {
  const again = await awaitRuntimeReadyForJob(ctx, job);
```

那道等待的用途是：轮前凭据续期会重启 dsh 子进程，而开头的就绪门跑在续期之前，看不到这次重启。
所以它只对**要 prompt 子进程**的车道有意义。

但 `tool` 与 `a2a` 都不碰 dsh：tool post 是一次确定性的 MCP 调用，a2a 是远端回合。对这两类，
这道等待**买不到任何东西**，却要付满 `RUNTIME_READY_WAIT_MS = 120_000`（桥在重启时还有
sticky grace，可再翻一倍）。

## 实测（2026-11-10）

`scripts/test-tool-posts.mjs` 的 ctx 没有 `dshBridge`（tool 用例本来就不需要），于是
`undefined !== true` 成立 → 进入等待 → `while (!ctx.dshBridge?.isReady())` 空转到 120 秒上限：

| | 修前 | 修后 |
|---|---|---|
| `test-tool-posts` 单跑 | **122 s** | **1 s** |
| `test-tool-posts` + `test-fleet-runs` 并发 2 | **121 s / 122 s（该用例必挂）** | **1–2 s，34/34 绿** |

同一文件里 `test-fleet-runs.mjs:97` 早就记过同一个坑（"dshBridge 缺席时会按
RUNTIME_READY_WAIT_MS = 120s 空等到上限"），它是靠给 ctx 挂 `dshBridge: { isReady: () => true }`
绕过去的——那是绕过，不是修复。

**生产影响**：tool post 落在运行时重启窗口（或没接桥的部署上）会被无谓地拖最多 120 秒；
它自己只需要一次 MCP 调用。

## What Changes

`server/cron-runner.js`：post-renewal 就绪等待按 target 分流——`tool` 与 `a2a` 跳过，其余照旧。
注释写明为什么这两类不需要它，以及实测的代价。

## Capabilities

（无 —— 修的是等待的适用范围，车道语义未变：tool 仍是确定性 MCP 调用，a2a 仍是远端回合。）

## 非目标

- **不改 `awaitRuntimeReadyForJob` 本身**：门对 persona/cluster 仍然必要（续期重启就是它要覆盖的）。
- **不改 `test-fleet-runs.mjs` 的 bridge 替身**：那是它自己的夹具选择，行为不受本单影响。

## 验证

- `test-tool-posts` 单跑 8/8 绿、1 秒（原 122 秒）
- 原必挂的两文件并发组合连跑 2 次：34/34 绿、1–2 秒
- persona/fleet 相邻套件 131/131 绿（agent-runner / fleet-core / fleet-runs / cron-parity）
