# Tasks — add-acp-input-request-owner

> 落地状态（2026-11-12 00:50）：代码已在**两条线**上，`release/cell-session-persona` 773ba1c11
> （生产出片源）、`main` 69d83dc48（cherry-pick，冲突只因 main 侧的 `billingKeyFromHome` 导入，取并集）。
> **尚未出片上产**：这条改动在没有 ACP 部署、且端点令牌未配时是惰性的，随下一次例行滚片带出。
> 端点开关（3.2）与 ACP 真机（4.x）仍待部署侧拍板。

## 1. descriptor 带部署者身份

- [x] 1.1 `composeDescriptor(...)` 增 `deployerEmail` 入参，小写规范化后写入 `metadata.deployer_email`（键名沿用本文件既有 snake_case：`billing_key_ref` / `effective_model` 同风格，非 camelCase）；空/缺省**不写这个键**（旧条目形状不变），验证=纯函数用例两种输入各一
- [x] 1.2 部署动作把**既有鉴权上下文**里的部署者邮箱传进来：`gateway/packs.js` 的 `deployToRegistry({ …, deployerEmail: user.email })`，取自已认证会话，不读请求体
- [x] 1.3 反证：把「空身份也写键」注入 → 1.1 的空值用例红（已做，还原后复绿）。`req.body` 那条未单独反证——路由侧没有读该字段的代码路径，等于没有可注入的攻击面

## 2. runner 取 owner 的顺序

- [x] 2.1 `inputRequestOwnerOf(descriptor, config)`（`agent-runner/compose-acp.js`，纯函数）：`descriptor.deployer_email → INPUT_REQUEST_OWNER_EMAIL → 空`；`manager.js` 的 ACP 分支用它，两者皆空仍不挂该行，验证=三种组合各一用例（含空白串视为无值）
- [ ] 2.2 `agent-runner/config.js` 的兜底**已保留**（未改该文件），但还没在那里加「优先级谁覆盖谁」的注释；注释在 `compose-acp.js` 与 `manager.js` 里写了
- [x] 2.3 反证：把优先级倒过来（env 覆盖 descriptor）→ 2.1 的「只有 descriptor」用例红（已做，还原后复绿）

## 3. 平台端点开关

- [x] 3.1 无令牌=404 的行为未改，验证=既有 `test-input-request-http-mount` 5/5、零 diff
- [ ] 3.2 部署清单给 `platform` 增 `INPUT_REQUEST_MCP_TOKEN`（值进 secrets）；配前 404 / 配后 401 两端各验一次。**当前生产未配**，实测端点返 404 `not_configured`

  **开通 runbook（2026-11-12 已核过地址，未执行——执行会重启 runner，打断在跑回合）**：

  ```bash
  # 1) 端点令牌（值只进 k8s Secret，不进 git；platform-secrets 本来就是带外创建）
  TOK=$(openssl rand -hex 24)
  kubectl --context cheap -n fd-prod patch secret platform-secrets --type merge \
    -p "{\"data\":{\"INPUT_REQUEST_MCP_TOKEN\":\"$(printf %s "$TOK" | base64)\"}}"
  # 2) runner 侧三件（URL 用钉死的 ClusterIP：该 pod 解不了集群 DNS，见
  #    MANDATE_VERDICT_URL=http://10.43.207.210:3100 的既有先例）
  #    agent-runner-serving.yaml 增：
  #      INPUT_REQUEST_MCP_URL=http://10.43.207.210:3100/api/mcp/input-request/mcp
  #      INPUT_REQUEST_MCP_TOKEN ← secretKeyRef platform-secrets/INPUT_REQUEST_MCP_TOKEN
  #    （INPUT_REQUEST_OWNER_EMAIL 不再需要：owner 现在来自 descriptor.deployer_email）
  # 3) 生效＝platform 与 agent-runner-serving 各重建一次（envFrom 只在启动时读）
  #    验：配前 POST → 404 not_configured；配后错令牌 → 401 unauthorized
  ```

## 4. 真机验收（ACP）

- [ ] 4.1 部署一个 harness=`acp-claude-code` 的 agent（runner 已 allowlist，`/opt/harness-acp/node_modules/.bin/claude-code-acp` 在镜像里）
- [ ] 4.2 让该 agent 真实调用一次 `request_input`：卡片出现 → 作答 → 工具返回 `{state:"answered"}`，全程无 `asks`/`userQuestions` 依赖
- [ ] 4.3 归属校验正反例：owner 能答、陌生人 403（照 `scripts/verify-inpod-input-request-authz.mjs` 的形状扩到 ACP）
- [ ] 4.4 勾掉 `archive/2026-11-11-add-input-request-cards/tasks.md` 的 6.2(b) 备注

## 5. 规格与归档

- [x] 5.1 `openspec validate add-acp-input-request-owner --strict` 绿
- [ ] 5.2 归档后 `input-request-cards` 的归属要求与 `a2a-agent-serving` 的 descriptor 要求各自多一条场景
