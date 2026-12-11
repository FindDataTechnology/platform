# 2026-12-11 — tide 验收岗用 Steel（本地 + 远程）真跑验收通（实测）

## 问题（用户提出）
「之前说 CI 的问题导致没法测试/验收，现在 CI 绿了，是不是可以让 tide 的验收岗用本地和远程的 Steel 来验收？」

## 答案：可以，且已端到端实测通过。

## 链路（早已接线，只差把 Steel 指给验收岗）
```
tide gate 的 browser-steps 断言
  → server/browser-steps-probe.mjs: buildBrowserStepsRunner
  → HTTP POST {FACET_BROWSER_BASE_URL}/api/browser/run
  → facet/browser-domain/broker.js: broker.run({owner, steps})
  → Steel provider (facet/browser-domain/providers/steel.js) → real browser
  → 映射 pass | fail | unknown（unknown 不算过）
```
facet 侧注册：`facet/index.js:321` —— 设 `STEEL_BASE_URL` 才装 steel provider 并挂 `/api/browser/*`；未设则诚实地不挂（degrade）。

## 三个开关（验收岗接线）
- `FACET_BROWSER_BASE_URL`（tide 侧）：facet 的地址（broker）。未设 ⇒ browser-steps 恒 unknown。
- `FACET_INTERNAL_TOKEN`：内部鉴权。
- `FACET_BROWSER_OWNER`：steps 跑的身份（服务道无登录态，须配）。
- facet 侧：`STEEL_BASE_URL`（+ 可选 `STEEL_API_KEY`）。

## 实测证据（2026-12-11）
1. **本地 Steel**（`/private/tmp/steel-browser`，API :3000，`/v1/sessions`→200）：
   - 起 facet `HOST=127.0.0.1 PORT=8081 STEEL_BASE_URL=http://127.0.0.1:3000`
   - `POST /api/browser/run {"steps":[{"op":"goto","url":"https://example.com"},{"op":"assertText","text":"documentation examples"}]}`
   - → `{"status":"pass","evidence":{"page":{"url":"https://example.com/","title":"Example Domain"},"ran":2}}`
2. **远程（集群）Steel**（`fd-prod/steel` pod 1/1，ClusterIP :3000，经 `kubectl port-forward :13000`）：
   - facet `PORT=8082 STEEL_BASE_URL=http://127.0.0.1:13000`
   - 同一请求 → `{"status":"pass","...":"Example Domain","ran":2}`

## 两个实测坑（真实，已记录）
1. **`HOST` 必须 loopback**：`facet/index.js` 的 `localIdentityPosture` 只对 loopback 给 localMode 身份；`HOST=0.0.0.0` 时 401（`ownerOf` 拿不到 email）。
2. **step 契约用 `op` 不是 `kind`**：`{op:"goto",url}`, `{op:"assertText",text}`, `{op:"assertVisible",target}`, `{op:"click",target}`, `{op:"fill",target,value}`。
3. **example.com 文本变了**：现在页面 innerText 是 "This domain is for use in documentation examples…"，**不再有 "Example Domain"**——断言该串会（正确地）fail。写验收断言别用旧 example.com 文案。

## 结论
tide 验收岗现在具备用 Steel 做**真浏览器验收**的能力（本地 Steel 给开发快验，远程集群 Steel 给隔离/线上态验）。CI 绿是代码判据，Steel 验收是**运行态判据**——两者互补，正是「每个改动自己跑完验收」要的最后一环。

## 接线到实际 gate 的剩余步骤
- 部署侧给 tide-dispatch 进程设 `FACET_BROWSER_BASE_URL`/`FACET_INTERNAL_TOKEN`/`FACET_BROWSER_OWNER`（当前实测是手起 facet 验证链路，生产 gate 进程的 env 待配）。
- 任务的 acceptance 声明 `kind: "browser-steps"` + `steps:[{op:…}]`；gate 即走此路。
