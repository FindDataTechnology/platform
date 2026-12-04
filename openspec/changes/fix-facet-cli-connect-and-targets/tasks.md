# Tasks

## 1. connect 设备授权失败回退

- [ ] 1.1 `facet/cli/facet.js` 的 `deviceFlow`（`:803-832`）：起点失败（非 2xx，尤其 `invalid_client`）时捕获，回退到既有「打开铸造页 + 粘贴」车道并打印原因，不再直接 throw 退出。验证：`facet connect --no-open` 在 device client 未注册时进入粘贴车道而非报错。
- [ ] 1.2 提供一个允许 `device_code` grant 的 public client（或换用可用的 client_id）。验证：`curl -X POST auth.../oidc/device/auth -d client_id=<新id>` 不再 invalid。

## 2. target 解析归一

- [ ] 2.1 target 解析处：小写化 + 别名 `cc → claude-code`（及帮助文案统一为实际 key）。验证：`install <id> --target CC` 与 `--target claude-code` 等价落盘。
- [ ] 2.2 未知 target 仍抛结构化「不支持的目标」并列出支持项。

## 3. qoder 命令

- [ ] 3.1 target 表增加 `command` 字段（`qoder → qodercli`），`writeMcpConfig`（`:508`）用 `t.command ?? target` spawn。验证：`--target qoder --write-mcp` 调用 `qodercli` 而非 `qoder`（无 ENOENT）。

## 4. 验收

- [ ] 4.1 实跑：`connect --no-open` 可用（设备或粘贴）；`install --target CC` 成功；`--target qoder --write-mcp` 调用正确二进制。附命令输出证据。
- [ ] 4.2 帮助/README/代码三处 target 列表一致。
