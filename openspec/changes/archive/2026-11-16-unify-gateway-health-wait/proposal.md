# unify-gateway-health-wait

## Why

单测里有 **8 个文件各写了一份「等网关健康」的循环**，而且预算不一致：`cell-gateway` /
`cell-bindings` / `gateway-sessionless` 是 80×250ms=**20 秒**，`onboarding-hosted` 是
120×250ms=**30 秒**，`session-share` / `mp-auth` / `mp-demo` 各写一遍，`app-pairing` 是
300×100ms=**30 秒**且注释里已经把教训写下来了：

> 30s, not 15s. … a cold node boot on a contended 2-core runner legitimately takes longer,
> and the same bound is read as a hard failure when it does (CI run 42477779338:
> "server on 3659 never became healthy" … while the file passed 15/15 on the same commit
> locally). … a genuine boot regression still exhausts the window and fails.

也就是说：**这条教训仓里学过、只落在了一个文件上**。其余几个 20 秒预算的文件在慢机上
（2026-11-16 实测本机 swap 已用 5.4/6.1GB 时）每个用例都白等满 20 秒再报
`gateway never became healthy`，一个文件因此烧掉 301 秒——**看起来像「这个文件很慢」，
其实是夹具预算不够**。同一段代码 8 份拷贝还意味着下次再学一次只会改到其中一份。

## What Changes

- 新增 `scripts/lib/wait-for-health.mjs`：一个 `waitForHealthy(base, opts)`，
  预算缺省 **30 秒**（与 `app-pairing` 已定的口径一致，理由抄它注释里的 CI 实证），
  可用 `HEALTH_BUDGET_MS` 覆盖；支持「子进程已退出就早退」与「失败时带上子进程日志」。
- 8 个文件改为调用它，删掉各自的循环。**每个文件原有的报错文案保持不变**（由
  `failMessage` 回调生成），断言与用例数一条不动。
- 新增 `scripts/test-gateway-health-wait.mjs`：纯函数自证（预算/轮询次数/早退/文案），
  外加一条**结构断言**——被收编的文件里不许再出现自己写的 `healthz` 轮询循环。

## Impact

- 只动测试夹具，不动产品代码、不动 CI 拓扑。
- 缺省预算从 20s → 30s：慢机上把「白等 20 秒后失败」变成「等到真的起来」；真 boot 回归
  仍会耗尽窗口并失败（`app-pairing` 注释里已论证过这条口径）。
