---
name: facet-connect
description: 铸造 wgk- 调用键并连接谦面 MCP，让本会话能真调 facet 工具面。当用户说要连谦面 MCP、铸调用键、facet connect、用 facet 的工具时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.1"
---

# 连谦面 MCP（facet-connect）

facet 的工具面（MCP）需要一个 **wgk- 调用键**。connect 铸取它、存本地 0600、并（征得同意后）写进你 harness 的 MCP 配置。

## 一条命令

```bash
facet connect <harness>
```

- 缺省打开铸造页让你登录、从 stdin 读键；`--key wgk-…` 可无交互粘贴。
- 成功即：键验活、存 `~/.facet/credentials.json`（0600）、该 harness 里可用 facet 的 MCP 工具。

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

connect 成功后，本会话就有 `mcp__facet__*`（或 registry 暴露）的工具——按工具描述调即可，不必自己拼 HTTP。
