---
name: use-facet
description: 在任意 AI harness 里使用谦面（facet）。装市场功能集 pack、铸造 wgk- 调用键连 MCP、按名或按 agent 配置 harness、调用 facet 暴露的 MCP 工具。当用户想"装功能集/套件"、"连谦面的 MCP"、"配 harness"、"用谦面/facet"时读本技能。
---

# 在 harness 里使用谦面（facet）

谦面是一个「功能集市场 + 执行面」。你不用打开它的网页控制台——下面这些 CLI 命令和 MCP 工具，在任何支持终端/MCP 的 AI harness 里都能直接驱动。

## 0. 先确认 facet 在 PATH

```bash
facet --version            # 有输出就绪；没有 → npm i -g @finddatatechnology/facet
facet doctor               # 环境体检：逐项 ✓/✗ + 给下一步命令（从零到跑起来先跑它）
```

`facet doctor` 只读检查 node/harness/provider/wgk-·sk- 两把键/已装 pack/tide 台账，缺什么、下一步敲什么，一目了然。有缺就 exit 1。

## 1. 装一个市场功能集（pack）

一个 pack = 内联技能 + registry MCP 引用 + persona 角色。装它就把技能落到你当前 harness 的技能目录。

```bash
facet list --line <line>                       # 先列目录找 id
facet install <packRef> --target <harness>     # harness ∈ claude-code|cursor|codex|qwen|opencode|gemini-cli|zcode|workbuddy|qoder|pi|openclaw|hermes|trae
facet update [packRef] [--target <harness>]    # 把已装 pack 重取到最新版（无订阅副作用）
facet uninstall <packRef> --target <harness>   # 只撤台账记过的字节，MCP 配置与别人装的不动
```

`--target` 省略时会自动发现本机已装的一个 harness；多个会列出来让你选，不猜。

## 2. 连 MCP（让 agent 真能调 facet 的工具）

```bash
facet connect <harness>            # 铸 wgk- 调用键 +（征得同意后）写入该 harness 的 MCP 配置
facet connect --show               # 看本地存的键
facet connect --clear              # 清本地键
```

`connect` 还会顺带装「使用指南」能力包（facet-guide / tide-guide）进该 harness，让 agent 从零就会用。只想铸键不装指南：`facet connect <harness> --no-guides`。

## 3. 选 harness（默认 / 按 pack / 按 agent）

```bash
facet harness set-default doubao        # 全局默认（不指定时用谁）
facet harness set --pack <packId> qwen  # 某 pack 用谁
facet harness set --pack <id> --agent <aid> opencode   # 某 agent 用谁（最具体）
facet harness list                      # 看三层有效值 + 来源
```

解析序：显式 `--harness` > agent > pack > 全局默认 > 内建 dsh。chat / tide 派发都走这条。

## 4. 跑一轮本地会话 / 派活

```bash
facet chat --prompt "..."                          # 内建 dsh 跑一轮（BYOK，不触达平台）
facet chat --harness doubao --prompt "..."         # 用豆包 ACP
facet chat --pack <packRef> --agent <id> --prompt "..."  # 带 pack 的 persona+技能+MCP
```

## 5. 本地看板（dashboard）

想在浏览器里看舰队 / 派活 / 看任务轨迹——本地起一个免登录看板，不用登录平台：

```bash
facet dashboard [--port <n>] [--no-open] [--data <dir>]   # 主名；别名 facet board，同实现
```

只绑 `127.0.0.1`、免登录（匿名即机主 `owner@local`），打开 `#/fleets` 即可见你的团队、舰队、波次与任务面板。`--no-open` 只打印地址；`--data` 指定数据根（`fleets.db` / 波次台账都在那）。**绑到非 loopback 地址时免登录关闭**，按未认证处理（防公网暴露管理员）。

## 6. MCP 工具面

`facet connect` 成功后，本会话里就有 `mcp__facet__*`（或 registry 暴露）的工具——按工具描述调用即可，不必自己拼 HTTP。

## 7. tide（基于 facet 的编码方案）

tide 把 OpenSpec change 派给 ACP worker 真跑、过 gate——**它建在 facet 之上**：同一份 `~/.facet/tide.db` 台账、用 `facet chat` 跑回合。两种入口等价：

```bash
tide <status|list|show|events|dispatch|ask> …     # 独立命令
facet tide <status|list|show|events|dispatch|ask> …   # 同一个（随 facet 来，无需另装）
```

详见 `use-tide` 技能。

## 何时不该用

- 只想读目录不装：`facet list` / `facet search`。
- 要改发布态 / 权限：那是创作者/管理员路径（`facet publish`、组权限），普通使用别动。
