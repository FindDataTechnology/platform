---
name: facet-connect
description: 铸造 wgk- 调用键并连接谦面 MCP，让本会话能真调 facet 工具面。当用户说要连谦面 MCP、铸调用键、facet connect、用 facet 的工具时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.2.0"
---

# 连谦面 MCP（facet-connect）

facet 的工具面（MCP）需要一个 **wgk- 调用键**。connect 铸取它、验活、存本地 0600。写进 harness 配置的是下一步（install/auth），不是 connect 本身。

## 第一站：先体检

```bash
facet doctor          # 只读：node / harness / provider / wgk- 与 sk- 两把键 / tide 台账，并给出下一步命令
```

doctor 会把「键没铸」「键没写进 harness」分别点出来——比盲试 connect 快。

## 铸键

```bash
facet connect                  # 缺省打开铸造页让你登录、从 stdin 读键
facet connect --key wgk-…      # 无交互粘贴
```

- 成功即：键验活、存 `~/.facet/credentials.json`（0600）。
- `--registry <url>` 换 liveness 校验的 registry；`--no-open` 不自动开页面。

## 写进 harness 的 MCP 配置（另一步）

connect 只铸键、存键；**把 MCP 连接写进某个 harness 是 install / auth 的动作**：

```bash
facet install <packRef> --target <harness> --write-mcp     # 装 pack 时一并写 MCP 配置
facet auth <packRef> --target <harness> --write-mcp        # 已装过、只补 MCP 配置
```

- 默认是否写入取决于 TTY 下的确认；要确定性就显式给 `--write-mcp` 或 `--no-write-mcp`。

## 查/清

```bash
facet connect --show     # 看本地存的键（掩码）与可见 server
facet connect --clear    # 清本地键
```

## 两把键别混

- **wgk-**（connect 铸）= 工具面调用键，连 MCP / 调 facet 工具。
- **sk-**（`facet key provision` 铸）= 模型调用键，付你自己的 LLM 费用。
两者不同域，不能互换。

## 装完即用

MCP 配置写好后，本会话就有 `mcp__facet__*`（或 registry 暴露）的工具——按工具描述调即可，不必自己拼 HTTP。
