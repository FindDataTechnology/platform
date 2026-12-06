# Tasks

## 1. 先证伪（旧代码泄漏）

- [x] 1.1 `scripts/test-team-directory-a2a-leak.mjs`：对已关闭端口转发 a2a，旧代码响应体为
      `{"error":{"code":"internal_error","message":"Cell unavailable: connect ECONNREFUSED 127.0.0.1:<port>"}}`；
      日志为空——两条测试均红。

## 2. 修转发失败面

- [x] 2.1 `gateway/proxy.js` 导出 `redactAddress`（原为模块私有）。
- [x] 2.2 `gateway/team-directory.js` 的 `upstream.on("error")` 客户端只回通用文案，保留 502 与
      `{error:{code:"internal_error",message}}` 形状；`err.message` 经 `redactAddress` 后写服务端日志。

## 3. 验收

- [x] 3.1 `node --test scripts/test-team-directory-a2a-leak.mjs` → 2/2 通过（绿）。
- [x] 3.2 `node --test scripts/test-proxy-cell-down.mjs` → 2/2 通过（未回归）。
- [x] 3.3 既有 team-directory 测试全绿：a2a-entry 6、cards-route 13、visibility 10、
      publish 22、upgrade 1。
