# Tasks

## 1. connect 设备授权失败回退

- [x] 1.1 `facet/cli/facet.js` 的 `deviceFlow`：起点失败（非 2xx / 不可达）不再 throw，返回 `null` 并打印原因；`connectRun` 见 `!key` 即走既有「打开铸造页 + 粘贴」车道。证据：`node --test scripts/test-facet-cli-connect.mjs` 新增两测——「deviceFlow: 起点 400 → null（不 throw）」与「CLI connect: 设备起点失败 → 回落粘贴车道并落盘」（真进程，stdout 含「回落」「铸造页」，`credentials.json` 落 `wgk-good`），45/45 全绿。
- [~] 1.2 注册允许 `device_code` grant 的 public client：**外部阻塞**。CLI 侧已留 `FACET_DEVICE_CLIENT_ID` 覆盖点（默认 `facet-cli`），但注册面在 mcp-gateway registry 的 auth-server（非本仓）且该服务当前 502（`curl https://mcp.finddatatech.cloud/.well-known/oauth-authorization-server` → 502，`kubectl -n mcp-registry get pods` 全 CrashLoop）。实况：`POST https://auth.finddatatech.cloud/oidc/device/auth -d client_id=facet-cli` → 400 `invalid_client`；现有 `facet-mcp-keyless`（`tvmzkpz3ld5kqlmse5se9`）→ 400 `device_code is not allowed for this client`。设备车道不可用时 1.1 的回退保证用户命令不死。

## 2. target 解析归一

- [x] 2.1 `parseArgs` 末尾统一 `normalizeTarget()`：trim + 小写 + `cc → claude-code` 别名。证据：单测「parseArgs: --target 归一」断言 `CC`/`Claude-Code` → `claude-code`、`QODER` → `qoder`；真进程测「install --target CC 等价 claude-code」断言输出 `→ claude-code（项目级）` 且不生成 `.CC` 目录。帮助与 README 的 target 列表同步为实际 key。
- [x] 2.2 未知 target 仍由 `targetDir()` 抛结构化错误并列出支持项。证据：单测断言 `targetDir({target:"nope"})` 抛 `/不支持的目标.*claude-code/`（`Object.keys(SKILLS_SUBDIR)` 全列）。

## 3. qoder 命令

- [x] 3.1 target 表 `qoder` 增加 `command: "qodercli"`；`writeMcpConfig` 用 `t.command ?? target` spawn，错误信息与回报行同样用实际命令。证据：`scripts/test-facet-cli-mcp.mjs` 新增真进程测「install --target qoder --write-mcp：spawn qodercli 而非 qoder」——假二进制同时放 `qoder`/`qodercli`，断言只有 `qodercli` 被调用、输出含 `qodercli mcp add-json`。

## 4. 验收

- [x] 4.1 定向实跑：`node facet/cli/facet.js --help` 输出新 target 口径；`node --test scripts/test-facet-cli-connect.mjs scripts/test-facet-cli-mcp.mjs scripts/test-facet-docs-facts.mjs` → 45/45 pass（含 CC 安装、qoder 二进制、connect 回退三条真进程用例）。生产设备链路未复跑：registry auth-server 当前 502（外部事件，见 1.2）。
- [x] 4.2 帮助 / README / 代码三处 target 列表一致：帮助 `--target claude-code|…|workbuddy`、README 同列表、`SKILLS_SUBDIR` 同为 13 个 canonical key；`test-facet-docs-facts.mjs` 的 target set 相等性断言 17/17 绿。
