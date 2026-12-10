---
name: facet-install
description: 装一个谦面（facet）市场功能集（pack）到当前 harness——技能、persona、MCP 引用落进 harness 的技能目录。当用户说装功能集/套件/pack、facet install、install a facet pack 时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.1"
---

# 装一个谦面功能集（facet-install）

一个 **pack** = 内联技能 + persona 角色 + registry MCP 引用。装它就把这些落进你当前 harness 的技能目录，之后的会话就能用。

## 先找 id（不知道装哪个时）

```bash
facet list --line <line>      # 列市场目录（line 如 lex/wire/company）
facet search <关键词>          # 按关键词搜
```

## 装

```bash
facet install <packRef> --target <harness>
```

- `<harness>` ∈ `claude-code|cursor|codex|qwen|opencode|gemini-cli|zcode|workbuddy|qoder|pi|openclaw|hermes|trae`
- `--target` 省略时自动发现本机已装的一个 harness（多个会列出来让你选，不猜）。
- `--json` 出结构化结果（`{ok, packId, version, target, written[], skippedKinds[], mcp[]}`）。

## 装完能做什么

- 技能进 harness 的技能列表、persona 进角色选择器；
- `facet packs` 看本机装了哪些（离线，读台账）；
- `facet update` 升级、`facet uninstall` 卸载（只撤台账记过的字节，MCP 配置不动）。

## 纪律

- 装是**版本快照**，不产生订阅、不推更新。
- 不在协作分支上盲装后 commit；装只落 harness 技能目录，不进代码仓。
- 要 MCP 真连接，还需 `facet connect`（见 facet-connect）。
