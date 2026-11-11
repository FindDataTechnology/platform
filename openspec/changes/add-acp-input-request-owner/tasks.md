# Tasks — add-acp-input-request-owner

## 1. descriptor 带部署者身份

- [ ] 1.1 `composeDescriptor(...)` 增 `deployerEmail` 入参：合法邮箱则小写规范化写入 `metadata.deployerEmail`；空/缺省则**不写这个键**（旧条目形状不变），验证=纯函数用例两种输入各一
- [ ] 1.2 部署动作把**既有鉴权上下文**里的部署者邮箱传进来（pack 创建者/私有包 owner/admin 的判定已在原处），验证=用例断言不从 `req.body` 读该值
- [ ] 1.3 反证：把取值改成 `req.body.deployerEmail` → 1.2 红；把空邮箱写成空串而非不写 → 1.1 红

## 2. runner 取 owner 的顺序

- [ ] 2.1 `agent-runner/manager.js` 的 ACP 分支 owner = `descriptor.deployerEmail || INPUT_REQUEST_OWNER_EMAIL`；两者皆空仍不挂该行，验证=三种组合（只有 descriptor / 只有 env / 都没有）各一用例
- [ ] 2.2 `agent-runner/config.js` 的兜底保留并加注释说明优先级（谁覆盖谁、为什么），验证=注释与 2.1 一致，且配置缺省时行为不变
- [ ] 2.3 反证：把优先级倒过来（env 覆盖 descriptor）→ 2.1 的「只有 descriptor」用例红

## 3. 平台端点开关

- [ ] 3.1 `input-request-cards` 的 http 挂载保持「无令牌=404」不变，验证=既有 `test-input-request-http-mount` 零 diff
- [ ] 3.2 部署清单给 `platform` 增加 `INPUT_REQUEST_MCP_TOKEN`（值进 secrets）；未配置时端点仍是 404，验证=配前 404 / 配后 401（错令牌）

## 4. 真机验收（ACP）

- [ ] 4.1 部署一个 harness=`acp-claude-code` 的 agent（runner 已 allowlist，`/opt/harness-acp/node_modules/.bin/claude-code-acp` 在镜像里）
- [ ] 4.2 让该 agent 真实调用一次 `request_input`：卡片出现 → 作答 → 工具返回 `{state:"answered"}`，验证=真机日志可见挂起与返回，全程无 `asks`/`userQuestions` 依赖
- [ ] 4.3 归属校验正反例：owner 能答、陌生人 403（照 `scripts/verify-inpod-input-request-authz.mjs` 的形状扩到 ACP）
- [ ] 4.4 勾掉 `archive/2026-11-11-add-input-request-cards/tasks.md` 的 6.2(b) 备注

## 5. 规格与归档

- [ ] 5.1 `openspec validate add-acp-input-request-owner --strict` 绿
- [ ] 5.2 归档后 `input-request-cards` 的归属要求与 `a2a-agent-serving` 的 descriptor 要求各自多一条场景
