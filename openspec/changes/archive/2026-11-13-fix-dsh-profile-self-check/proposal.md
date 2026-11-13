## Why

`node dsh-profile.js` 是**已发布的**生成器自检：它跑一遍 profile 生成，再用 19 条断言检查产物（含"provider 块里不许有路由级 `reasoning`"这条，正是 11-13 那次 `standard` 岗位每天必败的根因）。它有两个缺陷，合起来等于**这个守卫从来没起过作用**：

1. **它根本跑不起来。** `dsh-profile.js` 自带 top-level await（自检块），所以它是一个 **async module**；`llm-providers.js` 又静态 `import { RETRY_POLICY } from "./dsh-profile.js"`，而 `buildLlmProfile()` 是懒加载 `llm-providers.js` 的。当 `dsh-profile.js` **自己就是入口**时，这条懒边是在它仍在 async-evaluating 期间被走的——规范要求 `llm-providers` 的求值等待那个 async 模块完成，而那个模块在等 `llm-providers`：**死锁**。实测 HEAD 与工作树都只打出 dotenv 横幅就 `exit 13`（`Detected unsettled top-level await`）。原注释判断"这条边安全，因为对方只懒加载"，漏掉的正是"入口自己可以是 async 模块"。
2. **就算跑起来也红不了。** 19 条全是 `console.assert`——只打日志，进程照样 `exit 0`。

顺带暴露两处只会在"真跑到那一步"时才现形的问题：`rmSync(presetDir, …)` 引用了一个 0.2.0 起就不存在的 0.1.1 materialization 目录（`ReferenceError`），以及自检留下的 `preset-scope-selfcheck-agent` 行会留在 `presets.patch.yml` 里指向一个不存在的 agent。

## What Changes

- `RETRY_POLICY` 的定义移入 **叶子模块** `lib/retry-policy.js`（不 import 任何东西）；`dsh-profile.js` 与 `llm-providers.js` 都从叶子取，`dshProfile.RETRY_POLICY` 继续可用（re-export）。**断环**，而不是继续靠"懒加载所以安全"。
- 自检的 19 条 `console.assert` 改为 `check()`：不满足即 `throw`，进程非零退出。**守卫从此是闸**。
- 自检清理改按 0.2.0 的真实形状做：从 `.agent-presets.defs.json` 删掉自检 agent，并在清理**之后**重写 `presets.patch.yml`，不留死行。
- 新增 `scripts/test-dsh-profile-self-check.mjs`：spawn 真正的入口（这是唯一能复现"入口即 async 模块"的路径），在隔离的 `$DSH_HOME` 下要求 `exit 0` + 每条 OK 标记 + 自检产物不残留。两条注入（路由级 `reasoning`、恢复循环 import 边）都已实测能让它变红。

## Capabilities

### New Capabilities

（无。）

### Modified Capabilities

（无——本条要求是新加的，见下。）

## Impact

- `lib/retry-policy.js`（新增）、`dsh-profile.js`、`llm-providers.js`、`scripts/test-dsh-profile-self-check.mjs`（新增）。
- 产线行为：不改任何生成结果。改的是"这个自检能不能跑、能不能红"。`buildLlmProfile()` 的产物逐字节不变（`RETRY_POLICY` 同值，只是搬家）。
- 风险：`RETRY_POLICY` 是 `Object.freeze` 的常量对象，搬家后引用同一份；`scripts/test-llm-retry.mjs` 断言 `dshProfile.RETRY_POLICY` 仍绿（已跑）。
