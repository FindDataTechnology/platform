# Tasks: fix-lane-mcp-session-header

## 1. 证据（已完成）

- [x] 1.1 现象：经车道 `initialize` 200，`tools/call` 400 `{"code":-32600,"message":"Bad Request: Missing session ID"}`
- [x] 1.2 对照：同一枚票直连 `wire` ClusterIP，`initialize` 响应头 `mcp-session-id` **PRESENT**；
      经车道 **ABSENT** ⇒ 差异在车道，不在线侧、不在凭据
- [x] 1.3 读码定因：请求头只钉 `content-type`/`accept`/`authorization`；响应头只回抄
      `x-fd-line`/`content-type` ⇒ `mcp-session-id` 两个方向都丢

## 2. 实现

- [x] 2.1 `gateway/line-proxy.js` 增加两份白名单：上行 `mcp-session-id`/`mcp-protocol-version`/
      `last-event-id`，下行 `mcp-session-id`/`mcp-protocol-version`；构造请求头与回抄响应头各接一处
- [x] 2.2 SSE 分支补 `outcome:"ok"` 日志（该分支原先 `res.end()` 前不记录）
- [x] 2.3 保持「不整体透传」：`cookie`/`x-forwarded-*`/网关身份头一律不转发

## 3. 验证

- [x] 3.1 新增用例：假上游在 `initialize` 上发 `mcp-session-id` + 漂移检测（下行必须出现）
- [x] 3.2 新增用例：调用方带 `mcp-session-id` 与 `cookie`，断言上游收到前者、收不到后者
- [x] 3.3 回归：既有车道用例全绿（换票 / 跨线 401 / 无票 401 / `503 upstream_unresolved` /
      `502 upstream_error` / SSE 不缓冲）
- [x] 3.4 `openspec validate fix-lane-mcp-session-header --strict` exit=0
- [x] 3.5 判据固化：`scripts/verify-lane-session.mjs` 把「握手 → 会话 → 真工具调用」三段判成可重跑的体检，
      `--self-test` 四态自证（健康必须判通／会话头回不来／会话头没转发／连不上判不出）

> 红绿两臂（`scripts/test-line-proxy.mjs`，24 条）：
> 改后 **24 pass / 0 fail**；把 `gateway/line-proxy.js` 换回 `HEAD` 那版再跑
> **21 pass / 3 fail**，失败的正好是 3.1/3.2 新增的三条（下行会话头、上行会话头与 cookie 排除、
> SSE 会话头 + 流式 `ok` 日志）。既有 21 条两臂都绿 ⇒ 判据指向的确实是这次加的那两个方向，
> 不是别的什么东西顺手变红。
>
> 回归范围（如实记）：跑了与车道/网关直接相关的 9 个测试文件
> （`test-line-proxy` / `test-line-tracks` / `test-line-token-exchange` / `-seam` / `-renewal` /
> `test-line-credentials` / `test-line-assertion-keys` / `test-gateway-assembly` / `test-gateway-sessionless`）
> ⇒ **84 pass / 0 fail**。整仓 `npm run test:unit`（约 450 个 `test-*.mjs` 串行）跑过一次但被中断、
> 没有拿到结论，**不宣称全量通过**——本变更只碰 `gateway/line-proxy.js` 一个模块，上面这 9 个文件是它的
> 全部近邻。

## 4. 上产与线上复验

- [ ] 4.1 平台滚片后，在 pod 内按「真判据」复测：经车道 `initialize` → 记下 `mcp-session-id`
      → `tools/call`（`wire_datasets_list` / `lex_me`），期望返回真数据而不是 400
      （已固化为 `node scripts/verify-lane-session.mjs --base <入口> --line wire --key-file <path>`，
      exit 0 = 三段全通）
  - **2026-11-17 复核：修复在役，但真判据跑不了 —— 缺一把 `wire` 的客户 `sk-`。**
    ① 在役实证：`fd-prod/platform-…` 的 `/app/gateway/line-proxy.js` 里
    `LINE_PROXY_REQUEST_HEADERS` 在位（48 行）且在 229 行被逐名转发 ⇒ 代码面没丢。
    ② 平台侧没有可借的线票：`/data/data/app.db` 的 `user_line_credentials` **0 行**；
    wire 的票由线自己签发，不在平台库里。
    ③ 想用垃圾票走通三段不成立：`http://127.0.0.1:3100/api/lines/wire/proxy/mcp` 带
    `Authorization: Bearer sk-junk-header-probe` → **401 `invalid_credential`**（车道先做票交换，
    不是 presence-only）——所以**拿不到会话 id，第三段无从观察**。
    ⇒ 本项**判不出**，不是失败；解开只需一把真票，跑一次 `--key-file` 即可。
- [ ] 4.2 复测跨线票仍 401、无票仍 401（修头不能把拒绝面带歪）
  - **2026-11-17：两半里的「无票」这半已证** —— 同一路径不带票 GET/POST 均 **401**（pod 内实测）。
    「跨线票」这半仍需另一条线的真票（同样缺凭据），未测。

## 5. 已知边界

- 线侧 `/mcp` 门是 presence-only（垃圾 bearer 也 200），所以**只有 `tools/call` 返回真数据**
  才算通车；`initialize` 200 在任何一版都证明不了什么。
- 本变更只修转发面。若某条线的 MCP 实现是 stateless（不发 `mcp-session-id`），
  它照旧工作——白名单是「有则转发」。

## 归档豁免

归档豁免：2026-11-21 4.1 未做——判不出，平台侧无可借的 wire 客户 sk-（user_line_credentials 0 行），解开只需一把真票跑 scripts/verify-lane-session.mjs
归档豁免：2026-11-21 4.2 无票 401 已实测通过，跨线票缺另一条线的真票
