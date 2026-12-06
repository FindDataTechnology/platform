# Tasks

## 1. 前置调查：谁依赖客户端 Authorization

- [x] 1.1 盘 catalog 里的 external-service 条目（`agents.json`/`agents.example.json`/cloud doc）与 `getToken()` 有无 apiKey：是否存在**确实需要**客户端自带 `Authorization` 的上游（如上游自身要 session token、server 无法预置）。→ 无：唯一在册 `external-service` 是 `wanxing-token`，无 apiKey/apiKeyEnv；example 两条与 demo 内联目录也无 `external-service` 凭据；云端目录无 `external-service`。结论写进 proposal「Investigation」。
- [x] 1.2 决定裁决：默认 **strip**（与文件头/D5 一致）——客户端 Authorization 一律丢弃、始终注入 server token；如果 1.1 确有依赖，则对这些 app 走**显式白名单**，不默认放行。

## 2. 实现对齐

- [x] 2.1 `server/routes/external-services.js` :34-45：按 1.2 改——strip 情形删除「客户端 auth 优先」分支，永远用 `getToken()`；白名单情形仅对声明项放行客户端 auth（其余 strip）。白名单 = `EXTERNAL_AUTH_PASSTHROUGH`（逗号分隔 id，默认空）。
- [x] 2.2 文档订正：:4-6 文件头 + `createWebProxy` 注释与实际一致（不得一句 strip、一句 forward）；`.env.example` 记录白名单。
- [x] 2.3 `web/src/pages/EmbeddedServicePages.tsx` iframe 加 sandbox（最小权限，不含 `allow-same-origin`）。

## 3. 测试固化（现 0 覆盖）

- [x] 3.1 新增 `test/external-proxy-auth.test.mjs`：
  - strip 情形：请求带 `Authorization: Bearer evil` → 上游收到 `Bearer <server-token>`（不是 evil）；请求不带 → 上游收到 `Bearer <server-token>`。
  - 无 server token 且客户端带 → 上游无 auth。
  - 白名单 app → 客户端 auth 才转发；未列出的兄弟 app 仍 strip。
- [x] 3.2 断言 `createWebProxy` 行为与文件头声明一致（用测试当文档）。

## 4. 验收

- [x] 4.1 `node --test test/external-proxy-auth.test.mjs` 绿（4/4）；改前同一测试红（上游收到 `Bearer evil` / 未收 server token）。
- [x] 4.2 集成等价验收：本地起上游回显 + express 代理，断言 server token 生效、伪造客户端 auth 不顶替（部署态 ego 未跑，见 proposal 风险）。
- [x] 4.3 回归：无 server token 的公开 upstream 仍正常（不注入 auth）；白名单 app 仍放行。
- [x] 4.4 负例：伪造客户端 Authorization 不能顶替 server token（strip 情形）。
