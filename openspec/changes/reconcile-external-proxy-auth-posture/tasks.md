# Tasks

## 1. 前置调查：谁依赖客户端 Authorization

- [ ] 1.1 盘 catalog 里的 external-service 条目（`agents.json`/`agents.example.json`/cloud doc）与 `getToken()` 有无 apiKey：是否存在**确实需要**客户端自带 `Authorization` 的上游（如上游自身要 session token、server 无法预置）。
- [ ] 1.2 决定裁决：默认 **strip**（与文件头/D5 一致）——客户端 Authorization 一律丢弃、始终注入 server token；如果 1.1 确有依赖，则对这些 app 走**显式白名单**，不默认放行。

## 2. 实现对齐

- [ ] 2.1 `server/routes/external-services.js` :34-45：按 1.2 改——strip 情形删除「客户端 auth 优先」分支，永远用 `getToken()`；白名单情形仅对声明项放行客户端 auth（其余 strip）。
- [ ] 2.2 文档订正：:4-6 文件头 + :21-22 `createWebProxy` 注释与实际一致（不得一句 strip、一句 forward）。

## 3. 测试固化（现 0 覆盖）

- [ ] 3.1 新增测试（`test/external-proxy-auth.test.mjs` 或既有族）：
  - strip 情形：请求带 `Authorization: Bearer evil` → 上游收到 `Bearer <server-token>`（不是 evil）；请求不带 → 上游收到 `Bearer <server-token>`。
  - 无 server token 且客户端带 → 明确（strip 则上游无 auth；白名单则转发）。
  - 白名单 app（若采纳）→ 客户端 auth 才转发。
- [ ] 3.2 断言 `createWebProxy` 行为与文件头声明一致（用测试当文档）。

## 4. 验收

- [ ] 4.1 `node --test` 上述用例绿。
- [ ] 4.2 真机 ego：打开一个 external-service 嵌入页（`/external/<appId>`）正常可用（server token 生效）；在 iframe 内 `fetch('/external/<appId>/...', {headers:{Authorization:'Bearer evil'}})` → 上游日志/回显显示用的是 server token（strip 生效），不是 evil。前后证据。
- [ ] 4.3 回归：无 server token 的公开 upstream 仍正常（不注入 auth）；不该 strip 的（白名单）仍放行。
- [ ] 4.4 负例：伪造客户端 Authorization 不能顶替 server token（strip 情形）。