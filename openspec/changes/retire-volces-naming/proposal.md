# Proposal

## Why

生产上推理流量走的是萬星词元（`LLM_BASE_URL=http://127.0.0.1:32080` → `sub2api`
Service），但代码与规格里仍以 `volces`（火山引擎）命名，而 `dsh-profile.js` 的兜底默认值
还是 `https://ark.cn-beijing.volces.com/api/coding/v3`。

两个后果，第二个更严重：

1. **认知污染**：读代码的人（包括 2026-11-23 的这次会话）会把「代码里写着 volces」
   读成「流量打 volces」。规格 `dsh-llm-providers` 自身第一条 requirement 的标题就是
   "Volces provider is registered as a dsh llm adapter plugin"，等于把错误命名
   升格成了契约。
2. **安全边界**：`process.env.LLM_BASE_URL || "<字节云地址>"` 这个 fallback 意味着
   **一次缺 env 的部署就会把客户请求连同我们的 `LLM_API_KEY` 发到第三方**。
   今天线上没出事，只是因为 env 恰好配了。

这是一次纯命名与默认值修复，不改任何运行时行为（除上述 fallback 的移除）。

**文档层的错误比代码层更严重**：`CLAUDE.md` 声称存在 `VOLCES_API_KEY` / `VOLCES_BASE_URL`
两个环境变量，并说「A fallback API key is baked into `server.js`」。实测这两个变量
**在代码里一处都不存在**（`grep -rn VOLCES_API_KEY` 零命中），而 `server.js` 里也没有
烘焙的 key。也就是说这份指示文件描述了一个不存在的配置契约——2026-11-23 的会话就是
照着它去理解系统的。文档与行为不一致时没有任何东西会响，这属于同一族缺陷。

## What Changes

- **移除死地址兜底**（安全修复）：`LLM_BASE_URL` 未配置时，LLM 路不生成（明确的
  "未配置"态），MUST NOT 回退到任何第三方地址。`dsh-profile.js:211` 及同族默认值一并处理。
- **provider id `volces` → `ciyuan`**（**BREAKING**，带迁移）：读路径接受旧 id
  （`volces` 作为 alias），写路径只用 `ciyuan`；存量 cell 的 `settings.yaml` 与
  `llm-default.json` 无需人工改写即可继续工作。
- 前后端「保留路由」判据从 **字面量 `"volces"`** 改为 **`provider.reserved` 布尔**，
  使前端与文案彻底脱钩具体 id（实测前端已用布尔，后端 5 处仍是字面量）。
- 代码与规格里指向火山引擎的注释/文档统一改为词元。
- **修正文档与实况不符**：`CLAUDE.md` 的 `VOLCES_API_KEY` / `VOLCES_BASE_URL` 条目、
  「烘焙的 fallback key」说法、"documents RAG (Volces-backed)" 表述，全部按实况改写
  （实际变量是 `LLM_API_KEY` / `LLM_BASE_URL`，无烘焙 key）。同一批清理 `README.md`、
  `DEPLOY.md` 里同族表述。
- **不改变**：模型名单（`VOLCES_MODELS` 的内容不变，仅变量名改）、计费口径、
  重试策略、`ciyuan-account` 逐用户覆盖链。

## Capabilities

### New Capabilities

无。本次不引入新能力。

### Modified Capabilities

- `dsh-llm-providers`：环境驱动路由的 provider id、默认值兜底行为与「未配置」语义改变。
  该 spec 现有 "Volces provider is registered as a dsh llm adapter plugin" 一条，
  需改写为 provider id `ciyuan` 并补「未配置时 MUST NOT 回退第三方」的硬约束。
- `ciyuan-provider-surface`：该 spec 描述词元的准入/服务面，本身正确；本次仅需
  确认其措辞与改名后的一致（如需改动，只改身份措辞，不改判定语义）。

## Impact

- 受影响代码：`dsh-profile.js`、`llm-providers.js`、`server/routes/llm.js`、
  `server/llm-guard.js`、`server/llm-lane.js`、`server/effort-gate.js`（注释）、
  `agent-runner/manager.js`、`dsh-bridge.js`、`electron/main.js`、`server/trace.js`、
  `bootstrap/first-run.js`。实测 92 处引用（含注释与测试）。
- 前端：`web/src/components/llm/ProviderCard.tsx`、`web/src/pages/ModelsPage.tsx`
  已用 `provider.reserved` 布尔，无需改动。
- 迁移：存量 cell 的 `settings.yaml`（`provider: volces`）与 `llm-default.json`
  需被 alias 层读取；不需要批量改写文件。
- 回滚：alias 层保留双向（旧 id 可读），回滚只需恢复 `ciyuan → volces` 的写入侧，
  已改过的 cell 配置仍可被旧代码读（因为旧代码认 `volces`，需要反向 alias）。
  **本项在 tasks 里必须显式验证**。
