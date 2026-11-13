# Tasks — fix-deputy-attribution-self-report

## 1. 身份注入收成单一咽喉

- [x] 1.1 `server/fleet-mcp-hints.js` 加纯函数 `withSelfIdentity(body, args)`：有身份则并入 `selfIdentity` 键，无身份则原样返回（不多出空键）
- [x] 1.2 `server/fleet-mcp.js` 的 `bridgePost` 改为 `bridgePost(path, body, rawArgs, { timeoutMs })`，内部用 `withSelfIdentity` 造 body
- [x] 1.3 `toolReport` / `toolEscalate` / `toolDispatch` 三处直呼 `fetchWithTimeout` 并入 `bridgePost`（各自保留原 timeout）
- [x] 1.4 `toolDecisionQueue` 接收参数并把 `args` 传进 `bridgePost`；`toolDecisionResolve` / `toolDecisionEscalateToOwner` / `toolAuditorSubmitVerdict` 同
- [x] 1.5 dispatch switch 里 `case "decision_queue"` 改为传 `args`

## 2. 服务端五条路由转发自报身份

- [x] 2.1 `/api/fleets/escalate`：`resolveAttribution` 加 `selfIdentity: req.body?.selfIdentity ?? null`
- [x] 2.2 `/api/fleets/auditor/verdict`：同上
- [x] 2.3 `/api/fleets/deputy/queue`：同上
- [x] 2.4 `/api/fleets/deputy/resolve`：同上
- [x] 2.5 `/api/fleets/deputy/escalate-to-owner`：同上

## 3. 守卫

- [x] 3.1 新 `scripts/test-fleet-deputy-attribution.mjs`：`withSelfIdentity` 三例（注入 / 无身份 / 伪造键不可覆盖）
- [x] 3.2 同文件源码级守卫：`server/fleet-mcp.js` 内除 `bridgePost` 内部外不得出现 `fetchWithTimeout(`；每个 `bridgePost(` 调用点必须传 `args`
- [x] 3.3 先证明能红：临时在工具函数里加一处直呼 / 去掉一个 `args` ⇒ 守卫失败，还原后复绿
- [x] 3.4 跑 `test-fleet-orchestration.mjs`、`test-fleet-report-lane.mjs`、新用例全绿

## 4. 规格与实证

- [x] 4.1 `openspec validate fix-deputy-attribution-self-report --strict`
- [x] 4.2 归档并 validate `agent-fleet-decision-delegate --type spec --strict`
- [x] 4.3 出片、滚版、四份同片校验
- [x] 4.4 实证（2026-11-13 14:42:51Z / 14:43:33Z）：萬星·集群运营常务岗在新片上读到**非空**队列并落两条裁决——`resolved_by=deputy`、`resolved_by_model=deepseek-v4.1-flash`、`ruling_evidence` 完整；该舰队待裁 3→0。同 session 内此前 409 的轮次与成功轮次并存，说明修复生效且并发不再是硬阻塞。旁证：常务岗私有 patch 三条 `X-Fleet-*` header 齐全（deputy-1ei3ma / t6ef3t / company-ceo 实测），链路 patch→中继注入→唯一出口转发→路由转发 全程贯通
