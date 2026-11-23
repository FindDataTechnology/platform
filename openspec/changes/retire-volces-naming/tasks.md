# Tasks

## 1. 安全修复（最高优先，独立可合）

- [x] 1.1 删除 `dsh-profile.js` 里 `LLM_BASE_URL` 的死地址兜底：未配置时该路不生成
  providers，返回明确「未配置」态。验证：`LLM_BASE_URL` 未设时 `node dsh-profile.js`
  自检通过且产物里无任何 `volces.com` / `ark.cn` 字样。
- [x] 1.2 全仓核对是否还有别的「第三方默认端点」兜底（`||` 后跟外部 URL 的形态）。
  验证：`grep -rn '|| *"https\?://' --include=*.js | grep -v node_modules` 逐条判过。
- [x] 1.3 `.env.example` / README 写明 `LLM_BASE_URL` 必填及其含义（改为词元）。

## 2. provider id 改名与别名

- [x] 2.1 新增 `canonicalProviderId()` 别名层（单模块、单映射 `volces → ciyuan`）。
  验证：单元测试覆盖「旧 id 读作新 id」「新 id 原样返回」「未知 id 原样返回」。
- [x] 2.2 读路径全部过别名：settings 解析、`llm-default.json`、`server/llm-guard.js`、
  `agent-runner/manager.js`。验证：构造一个 `provider: volces` 的配置，运行时可正常选模型。
- [x] 2.3 写路径只产生 `ciyuan`：`dsh-profile.js` 的 `route` 常量、`llm-providers.js`
  的 `RESERVED_IDS`、`routes/llm.js` 的暴露 id。验证：新写出的 `settings.yaml` 里
  `provider: ciyuan`，且 `grep volces` 在产物中为零。
- [x] 2.4 重命名内部符号：`VOLCES_MODELS` → `CIYUAN_MODELS`、`effectiveVolcesRoute` →
  `effectiveCiyuanRoute`、`getVolcesOverride`/`setVolcesOverride`/`updateVolcesOverrideInput`
  → ciyuan 同形。验证：`grep -c VOLCES` 仅剩别名层与迁移测试。

## 3. 保留路由判据脱钩字面量

- [x] 3.1 后端 5 处 `providerId === "volces"` 改为语义判据（`reserved` 或
  `canonicalProviderId(...) === RESERVED_ID`）。验证：把 id 临时改成任意名，前后端仍
  正确识别保留路由（用测试桩，不改生产 id）。
- [x] 3.2 确认前端零改动（实测已用 `provider.reserved` 布尔）。验证：跑 `npm run web:build`
  与现有前端测试。

## 4. 文档与规格对齐实况

- [x] 4.1 `CLAUDE.md`：删 `VOLCES_API_KEY`/`VOLCES_BASE_URL` 条目与「烘焙 fallback key」
  说法，改为 `LLM_API_KEY`/`LLM_BASE_URL`；「Volces gateway」「Volces-backed」等
  表述改为词元。验证：`grep -in "volces\|火山" CLAUDE.md` 为零。
- [x] 4.2 同批清理 `README.md`、`DEPLOY.md` 的同族表述。验证：同上 grep 为零。
- [x] 4.3 主 spec `dsh-llm-providers` 的 requirement 标题与正文在归档后应为 ciyuan
  （本次 delta 已写，归档时生效）。验证：`openspec show dsh-llm-providers --type spec`
  中 `volces` 只出现在历史/别名说明里。

## 5. 回滚与验收

- [x] 5.1 **显式验证回滚路径**：假设回滚到旧代码（只认 `volces`），而 cell 配置已被
  新代码写成 `ciyuan`——确认回滚步骤包含反向别名，或确认存量 cell 尚未被写。
  验证：模拟一遍，写出结论（这是 D2 唯一的破坏性风险）。
- [x] 5.2 全仓 grep 验收：`grep -rn "volces\|Volces\|VOLCES"`（排除 node_modules、
  归档、测试夹具）应只剩别名层一处定义 + 迁移测试。
- [x] 5.3 真机验收（2026-11-24 完成）：部署 `sha-418b73f` 到 fd-prod，四角色同片。验证：活跃 cell 的 profile 里 provider id = **ciyuan**、`volces` 零命中；`apiKeyEnv: LLM_API_KEY` 正确；`.credentials.yaml` 0600 存在；公网 `/api/config` 200、词元上游 `POST /v1/chat/completions` 200 并返回真实推理结果。对照：不配 `LLM_BASE_URL` 时本地实测零第三方端点。

## 6. 归档

- [ ] 6.1 `openspec archive retire-volces-naming`（实现 + 验收后）。
