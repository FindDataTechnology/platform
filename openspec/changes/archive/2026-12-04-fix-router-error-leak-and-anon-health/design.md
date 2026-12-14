# Design

## 一个出口决定 client 看到什么

`respondCellDown` 是 `proxyHttp` / `proxyBufferedBody` 共用的失败出口，修在这里一次覆盖两者。HTML 导航分支本就不含 `err.message`，只有 JSON 分支泄漏。改为恒定 `{ error: "Cell unavailable" }`，把 `err.message` 经 `redactAddress` 脱敏后写 `console.error`：运维仍能看到 `ECONNREFUSED` 这类失败类型，但看不到 `<host:port>`。脱敏只针对 IPv4:port 与 `[IPv6]:port`，因为这是 Node 传输错误的两种打印形态。

## 匿名面复用同一判定

`router.js` 的 `isConnectFailure` 是认证路径判定「执行体死了」的唯一口径。匿名面不应另立一套，因此把它从模块私有改为导出，`router-entry.js` 的匿名转发传入 `onError: (err) => { if (isConnectFailure(err)) router.health.markDown(0); }`。冷却、`503 + Retry-After`、冷却后探针全部复用 `createRouter` 已有状态，无需新状态机。

## 已知范围

`gateway/team-directory.js` 的 a2a 转发有同形态的 `err.message` 拼接，但它属于团队目录契约自己的错误封套，不在本次登记范围内；留作后续独立评估。
