# Tasks

## 1. 默认/回退落到运行时

- [x] 1.1 设默认后真切运行时。实现落在 `server/runtime-bindings.js` 的 `ctx.applyDefaultModelToRuntime(id)`（`ctx.switchModelTo`，idle 即切、streaming 走 live step-snapshot、legacy 拒绝则置 `pendingDefaultModelId`），`server/routes/llm.js` PUT 去掉提前的 `model_changed` 广播并调用它；`switchModelTo` 只有在真移动时才广播 `model_changed`。验证：`server/runtime-bindings.test.js`（idle→切、streaming→park+回合末 flush）。
- [x] 1.2 护栏 `fell_back` 落到运行时。`guardDefaultLane` 在 fallback 时改写 `ctx.defaultModel`，`llm.js` 的 `default_set` 与 `sync` 两处 guard 之后按 `ctx.defaultModel.id` 再 apply（fallback 换的 id 也被切换）。运行时受个人/单元绑定时不切（绑定高于部署默认）。验证：同上单测 + 代码路径。
- [x] 1.3 事件语义：`current_model` 早已只报 `ctx.runtimeModel?.id || ctx.session?.model?.id`（`ws.js`）；去掉了默认变更时的假 `model_changed`，故默认变更不再冒充当前模型。

## 2. 验收

- [x] 2.1 单测红绿对照：`server/runtime-bindings.test.js` 在旧代码下 4 例全红（`ctx.applyDefaultModelToRuntime is not a function`），修复后全绿。
- [x] 2.2 前提证伪：`switchModelTo` 走 `runExclusiveRuntimeMutation`，idle 安全；live `model/set` 支持 streaming 中切（step-snapshot），legacy 运行时拒绝 → 新增 `pendingDefaultModelId` + `finishTurn` flush 通道。注意：boot 时 `guardDefaultLane` 用的是合成 ctx（无 `switchModelTo`），仍由 `server.js` 用 outcome 选 pick，本改动不影响 boot。
- [~] 2.3 真机（设默认后 `usage.model` 实测）：本次限本地定向单测（未出片/未部署），部署验收待出片后补。代码路径已单测覆盖。

## 前提证伪结论

- 「默认只改指针、从不切运行时」：**成立**（`llm.js`/`llm-guard` 均只写 `ctx.defaultModel` + 广播，无 `switchModelTo`）。
- 「暗车道每轮继续跑旧模型」：**部分证伪**。boot 的 `guardDefaultLane` 保证运行时启动模型是探测为 serving 的；所以「旧模型=刚判死的暗车道」并非普遍情形。真实可达路径是：运行时模型在进程生命周期内变暗（上游退役）后，管理员把默认改到另一个 serving 模型——旧实现下运行时留在暗车道继续失败。核心缺陷（默认变更不达运行时）仍成立。
