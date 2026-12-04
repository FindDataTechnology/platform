# Proposal

## Why

`server/web-fetch.js` 自称「Refuses … private/local hosts (SSRF)」，但只检查初始 URL 的**字面** hostname（`isPrivateHost`），不解析 DNS、不校验重定向后的目标，且 `redirect: "follow"`：

- 任意解析到 `127.0.0.1` / `169.254.169.254` 的域名（如 `127.0.0.1.nip.io`）直接绕过 `isPrivateHost`。
- 公网 URL 302 到内网同样绕过（redirect follow 只跟不验）。
- `res.text()` 整包读入后才 `slice(maxBytes)`，字节上限不限制内存（DoS 面）。

真机（platform pod 内）：`isPrivateHost("127.0.0.1.nip.io") === false`；`fetchUrlAsText("http://127.0.0.1.nip.io:18081/")` 返回本地服务的 `INTERNAL-SECRET-42`。入口：`POST /api/documents`（`type:"url"`）→ `extractSourceText` → `fetchUrlAsText`，抓到的文本落 `source_text` 并可 `GET /api/documents/:id` 读回——内网内容可被任意登录用户持久化读取。

## What Changes

- **解析并校验所有地址**：对目标的全部 A/AAAA 记录逐一拒绝私网/环回/链路本地/元数据段（`10/8`、`172.16/12`、`192.168/16`、`127/8`、`169.254/16`、`::1`、`fc00::/7`、`fe80::/10`、`0.0.0.0` 等）。
- **不跟随重定向**：`redirect: "manual"`，每一跳重新解析校验目标；拒绝跳向私网。
- **流式读取**：达到 `maxBytes` 立即中止，不再 `res.text()` 后截断。
- 保留既有代理 env 支持与超时。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复 `documents` URL 抓取的 SSRF 防护实现，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `server/web-fetch.js`（`isPrivateHost` 改为地址解析 + 校验；fetch 改 manual redirect + 流式读）。
- 影响人群：所有能用 `POST /api/documents` 抓 URL 的登录用户（当前可打穿 loopback/gateway/元数据）。

**Non-goals**：不改 PDF/文件上传路径；不引入外部 URL 白名单（先做正确的私网拒绝）。
