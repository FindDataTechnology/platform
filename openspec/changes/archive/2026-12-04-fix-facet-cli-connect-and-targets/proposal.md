# Proposal

## Why

`facet` CLI 是生态接入的主入口，三处缺陷让新用户按文档跑第一条命令即失败：

1. **`facet connect` 设备授权必失败且不回退（实跑）。** CLI 见 well-known 有 device endpoint 就走设备流程（`facet/cli/facet.js:803`），但硬编码 `client_id: "facet-cli"`（`:810`/`:832`）在 auth server 未注册 → 400，命令直接抛错退出，**不回落**到「打开铸造页 + 粘贴」。实跑：`npx @finddatatechnology/facet@latest connect --no-open` → `设备授权起点失败（HTTP 400）`；`curl auth.../oidc/device/auth -d client_id=facet-cli` → `invalid client facet-cli`。
2. **帮助宣传 `--target CC`，实际只认 `claude-code`（实跑）。** `:69`/`:91` 写 `--target CC|…`「默认 CC」，`:530-532` 严格按 `SKILLS_SUBDIR` key 查表，见 `CC`/大写即抛「不支持的目标」。实跑 `install <id> --target CC` 抛错，`claude-code` 正常。
3. **`--target qoder --write-mcp` 调用错二进制。** `:508` `spawnSync(target, t.cli(...))` 用 target 名当可执行，而 qoder 的 CLI 是 `qodercli`（`:333`/`:1735`）→ ENOENT，写 MCP 配置必然失败。

## What Changes

- **设备授权失败回退粘贴流程**：`deviceFlow` 起点非 2xx（尤其 `invalid_client`）时捕获，回退到既有「打开铸造页 + 粘贴」车道并说明原因；同时注册/指定一个允许 `device_code` grant 的 public client（或改用一个确实可用的 client_id）。
- **target 解析归一**：小写化 + 别名 `cc → claude-code`（及帮助文案统一为实际 key）；未知目标仍诚实报错。
- **target 命令字段**：target 表增加 `command`（`qoder → qodercli`），MCP 写入用该命令而非 target 名。
- 统一帮助/README/代码三处 target 口径。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。修复既有 facet CLI 接入/目标解析实现，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/cli/facet.js`（device flow、target 解析、spawn 命令）、README/USAGE 文案。
- 影响人群：所有新用户与装包目标（含 qoder）。

**Non-goals**：不改安装台账/字节撤销语义；不改 MCP 配置格式。
