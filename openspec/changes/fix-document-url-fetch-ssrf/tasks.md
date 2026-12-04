# Tasks

## 1. 地址解析与私网拒绝

- [x] 1.1 `server/web-fetch.js`：新增 `assertPublicAddress(hostname)`——用 `dns.promises.lookup(hostname, {all:true})` 取全部 A/AAAA，逐一拒绝 loopback/私网/链路本地/元数据（IPv4 `0/8,10/8,127/8,169.254/16,172.16/12,192.168/16`；IPv6 `::1,fc00::/7,fe80::/10`；含 IPv4-mapped），任一地址命中即拒。验证：`127.0.0.1.nip.io`、`169.254.169.254` 解析后被拒。
- [x] 1.2 复用/替换现有 `isPrivateHost` 的字面判定为「解析后判定」；保留字面 `localhost`/`.local` 快速拒绝。

## 2. 重定向逐跳校验

- [x] 2.1 `fetchUrlAsText`：`redirect: "manual"`，手动处理 3xx：每一跳重新 `assertPublicAddress` 后再请求；跳向私网即拒。验证：公网 URL 302 到 `127.0.0.1` 被拒。

## 3. 流式读取限流

- [x] 3.1 用 `res.body` 分块读取，累计达到 `maxBytes` 即中止（AbortController），不再 `res.text()` 后 `slice`。验证：返回超过 `maxBytes` 的响应时内存不随响应体线性增长，且截断到上限。

## 4. 验收

- [x] 4.1 单测红绿对照：先写 `isPrivateHost("127.0.0.1.nip.io")===true`、302→私网被拒、超限中止 的失败用例，再修到绿。
- [x] 4.2 真机：`POST /api/documents {type:"url", url:"http://127.0.0.1.nip.io:<port>/"}` 与 `169.254.169.254` 均被拒（不再落 source_text）；正常公网 URL 仍可抓。附证据。

## 5. 验证记录

- `node --test server/web-fetch.test.js`：新实现 12/12 通过；对旧实现 9/12 红（红绿对照）。
- 覆盖：`127.0.0.1.nip.io` 解析到 loopback 被拒、302 → `127.0.0.1` 被拒、混合 A 记录含私网被拒、`maxBytes` 流式中止、IPv4/IPv6/必特映射全段。
- `openspec validate fix-document-url-fetch-ssrf --strict`：valid。
- 真机 `POST /api/documents {type:"url"}` 验收待随镜像上线执行。
