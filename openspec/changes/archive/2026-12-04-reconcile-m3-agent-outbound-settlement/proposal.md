# Proposal

## Why

M3 出口判据「两个不同用户的 agent 互相调用、引用各自数据、完成结算」的第三项（结算）在 **agent↔agent 方向**不成立——出站调用走的是另一条不计结算的通道：

- 出站链路：`server/a2a-client.js:104-105` 用 `X-Authorization: Bearer <registry 凭据>` + `Authorization: Bearer <agent token>`，**不是** sub2api caller 键；`server/routes/delegation.js` 的 `delegate_task` 可指向市场 a2a（跨 owner），fleet/team/cron 同经此通道。
- 模型费由**目标部署者自己的 billing key** 承担（`agent-runner/manager.js` 取 `billing_key_ref`），无按 caller 扣费。
- settlement v2 的 `creditShare` 只在萬星 facade 触发，资格要求 `channel==="api"` + `authenticate` 的 `sk-` caller 键（`fd-wanxing/core.js:242`）+ `deployer != caller`；agent 出站从不带 `sk-` → 永进不了 creditShare → **无 `deployer_earnings`、caller 不扣费**。
- 即 K4「双向互调样本 ✅ · 各记部署者键成本」= 目标部署者替 caller 付费（caller 免费搭车），正是 ADR-0022 判为坏账的 v1 经济模型；而 roadmap `:239` 已称「M3 四切片至此全部完结且全上线」。且文档自相矛盾：出口表 `:372` 仍标 M3 ◐，`:391` K4 已 ✅。

## What Changes（含裁定）

二选一并记录依据：
- **(a) 让 agent 出站经萬星 facade、携 per-caller `sk-` 键**（或等价地把 caller 身份/计费键带入出站），以触发 `creditShare`，使 agent↔agent 走 settlement v2（caller 扣款、部署者得分成）。
- **(b) 明确 K4 只是 cost metering、非 settlement v2**；M3 保持 ◐，把 K4 文案从「完成结算」降级，出口判据改为「user→agent 方向已结算，agent↔agent 为成本计量（signal-gated 结算）」。
附：出口表 `:372` 与 K4 `:391` 状态统一；「引用各自数据」补一条真证据——两 agent 各经自己 owner 的 connector-mt PAT 读租户数据（connector 隔离已成立，live 401/403）。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

- `platform-billing`：明确 agent↔agent a2a 委派属内部 registry 双轨——目标部署者键承担成本、caller 不扣费、不产生 deployer 分成（ADR-0014 / ADR-0022），把出口判据从「互调并完成结算」校正为「user→agent 边界结算 + agent↔agent 成本计量」。

## Impact

- `server/a2a-client.js`、`server/routes/delegation.js`（若选 a，出站携 caller 键）、`fd-wanxing` core creditShare 资格；`docs/facet-wanxing-roadmap.md` K4/M3。
- 影响人群：跨 owner agent↔agent 调用的双方（计费/收益归属）、里程碑验收口径。

**Non-goals**：不改 user→agent 的 settlement v2（已正确）；不改 connector-mt 隔离。
