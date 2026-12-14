# facet-browser-capability-domain — 实现与运维边界

## 与现有 browser-lane 不重叠（5.3）

- `browser-use` / `browser-lane-service`（`server/browser-lane-service.js`、`server/browser-mcp.js`、`lib/browser-runtime.js`）是 **cell 内的 agent 工具车道**：身份 = cell 的 peer 进程、跟着回合、`@playwright/mcp` 当工具用。它服务「正在跑 turn 的 agent 需要一个浏览器」。
- 本域是 **身份化的外部可调执行资源**：`resolveUser` 解析 owner、按 owner 复用登录态、被 tide gate / 外部控制器在**回合之外**调用。二者轴不同，共存，不互替。若将来收敛，另提 change。

## 运维/安全边界（5.2）

- **Steel 是 public beta**（README 自述）：API 可能变。已把 Steel 相关隔离在 `facet/browser-domain/providers/steel.js` 一个文件，AP I 变动只改这里；部署镜像按 digest 钉。
- **控制端口默认无鉴权**（STEEL SECURITY.md 警告）：只能集群内 Service 暴露 + broker 共享密钥头，MUST NOT 裸暴露公网。部署 values 里落实（2.2）。
- **真站封禁 / 反爬**：自托管 headless 会被部分站点指纹识别（东财等早已封免费代理，见仓库 Gotchas）。被封必须读作 `unknown`/`unavailable`，**不假 fail、更不假 pass**。需真人 profile 时在桌面节点跑 Steel + 宿主 Chrome（`CHROME_EXECUTABLE_PATH`），仍是一个 runtime。
- **live-view 入口必须 owner 鉴权**：broker 的 `/api/browser/live-view` 经 `resolveUser`，非该 owner 打开被拒；Steel 的 `sessionViewerUrl` 含会话 token，不裸贴公共 URL。
- **内存/并发**：Steel + chromium 每 pod 重；部署按集群 86% 满盘 / 配额纪律设 `maxSessions` 与节点余量（2.2/2.3）。A 形态每个判据一次会话、跑完即 release（broker 已在 finally 释放），不跨判据泄漏浏览器。
- **auth token 走代理头**：tide 侧 `browser-steps-probe.js` 用 `x-facet-token` + `x-facet-user`（后者只有 token 同时正确才被 `identity.js` 采信，伪造无 token 的头被忽略）。`FACET_BROWSER_OWNER` 是 gate 跑步骤时的身份，未设 = browser-steps 保持 unknown，绝不假 pass。

## 已验证（真跑）

- `facet/browser-domain/broker.test.mjs` 11/11：A 三态、B handle、能力不匹配 unavailable（不换 provider）、跨 owner context 隔离（A 见自己 context、B 见 null）、live-view 能力门、未知 provider 拒绝、Steel 步骤词表映射、browser-steps 校验/求值/resolve。
- 端到端 probe 映射：pass→pass、fail→fail、unknown→unknown（gate 把非 pass 一律阻断）。
- `server/tide-gate.test.js` 9/9 回归绿。

## 待集群（2.2–2.5 / 4.5）

Steel 部署、真实 A 步骤+截图、跨 owner 隔离负例、含 browser-steps 判据的 tide 任务真跑——都需要集群里有 Steel。代码面已就绪并在 `STEEL_BASE_URL` 配置后自动挂载 `/api/browser/*`；`FACET_BROWSER_BASE_URL`+`FACET_BROWSER_OWNER` 配置后 gate 的 `browser-steps` 判据即通电。
