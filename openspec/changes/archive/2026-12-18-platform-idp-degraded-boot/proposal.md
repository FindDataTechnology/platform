---
story: none
story_exempt_reason: "可靠性机制面：IdP 不可达时的启动降级（不是产品功能）"
---

# Proposal: platform-idp-degraded-boot

## Why（2026-12-17 08:2x 实测事故）

舰队 disk-pressure 波 → mcp-registry 的 auth-server 被驱逐 → `auth.finddatatech.cloud`
的 OIDC discovery 500 → **platform 全部 pod CrashLoop**。代码位置：
`server/logto-auth.js` 的 `createLogtoAuth` 在 server 监听前跑 discovery，
现有 `fetchJsonWithRetry` 只兜 5 次（~31s）；长时间 IdP 故障（本夜 ~20min）
必然击穿 → `process.exit` → kubelet 重启循环。

后果面：IdP 挂了不只是「登录不了」——**平台的所有非登录面（项目管理、tide 看板、
知识检索、MCP 代理）一起不可用**。这是可用性放大：一个外部依赖的故障被放大成
整站故障。同夜实证：`platform.finddatatech.cloud` 502 持续 20+ 分钟。

## What Changes

1. `createLogtoAuth` 失败时不再 exit：身份面以 `degraded` 状态注册
   （登录路由答 503 + reason 具名，JWKS 校验拒绝并带原因），其余路由照常启动。
2. 后台重试：degraded 状态下每 60s 重试 discovery，成功即热切换回正常（幂等，
   不需要重启 pod）。
3. 健康面表达：`/api/health` 增加 `identity: ok|degraded`，edge/监控可区分
   「整站死」与「仅身份面降级」。

## 判据（能在真实数据上变红）

- 负例自证：discovery 500 时进程**不再退出**，非登录路由 ready，登录路由 503
  且 body 点名 idp_unreachable。
- 恢复：discovery 恢复后 60s 内 `/api/config` 回 200 且 health.identity=ok（同一进程）。
