---
name: facet-harness
description: 配置 facet 用哪个 AI harness：全局默认 / 按 pack / 按 agent 三层。当用户说配 harness、默认用豆包/qwen、按 agent 指定 harness、facet harness 时使用。
allowed-tools: Bash(facet:*)
license: MIT
metadata:
  author: finddata
  version: "1.12.0"
---

# 配 harness（facet-harness）

facet 用哪个 AI harness（dsh / claude / doubao / qwen…）可分层配置，解析序：**显式 --harness > agent 级 > pack 级 > 全局默认 > 内建 dsh**。

## 第一站：先体检

```bash
facet doctor          # 只读：node / 已装 harness / provider / 两把键 / tide 台账
facet harness list    # 本文件的主角：三层有效值 + 每层来源
```

doctor 说「未发现 harness」时，先装 harness 再回来配默认；它只读，不改配置。

## 兼容矩阵（13 目标 / 9 写模型键）

在给某个 harness 配 facet 之前，先看它对 facet 的兼容事实——配置文件在哪、模型键怎么写、MCP 支持到什么程度、什么坑会让「装好了但用不了」：

```bash
facet harness matrix                 # 13 行完整表（离线，读 lib/harness-compat.mjs）
facet harness matrix --target qwen   # 单 target 全字段：配置文件/键写入/MCP/自动化/坑/自检
facet doctor --target qwen           # 按该 target 真读本机文件：配置、sk- 键、MCP、审批门
```

矩阵与 `doctor --target`、`install` 的自动规避是**同一份数据**，不会各说一套。装到具体 harness 的落位与坑，以矩阵 + 该目标的 `docs/ecosystem/<target>.md` 为准。

```bash
facet harness set-default doubao              # 全局默认
facet harness set --pack <packId> qwen        # 某 pack 用谁
facet harness set --pack <id> --agent <aid> opencode   # 某 agent 用谁（最具体）
facet harness list                            # 看三层有效值 + 来源
facet harness unset --default                 # 清除某层
```

- 名字须在 catalog 已知集内（未知会拒绝并列可选）。
- 这一层配的是 **agent / catalog harness 名**；`facet chat --harness` 也接受显式 `dsh|acp|<catalog-id>`（显式覆盖配置层），但不收 tide 的通道别名（如 `doubao-cdp`——facet catalog 名是 `doubao`，见 facet-chat）。
- chat / tide 派发都走这条解析——设了 default=doubao，不带 `--harness` 就用豆包。
- 配置落 `~/.facet/harness.json`（0600）。

## Input

- **参数缺省**：`set-default <name>` 动全局层；`--pack` / `--agent` 未提供时只改全局层；name 缺省时不猜，`facet harness list` 先列三层有效值与来源。
- **歧义**：用户说「用豆包」但没说哪一层（全局 / 某 pack / 某 agent）——先 `facet harness list` 看现状，多个层候选时问用户要设哪层，不要替所有层都设。

## Handle states

- **If doctor 说未发现 harness**：先装 harness（见 facet-install）再回来配，本技能不改安装面。
- **If set 的名字不在 catalog 已知集**：会被拒绝并列出可选项——从列表里选，不手拼名字。
- **If 配完 chat 仍用错 agent**：核对解析序里更具体的层（显式 `--harness` > agent 级 > pack 级 > 全局），`facet harness list` 看每层来源。

## Output

- **完成后报告**：`facet harness list` 的三层有效值 + 来源（哪一层是谁设的），并说明「不带 `--harness` 跑 `facet chat` 即用新默认」。
- **失败时**：报拒绝原因（未知名 / 目标不存在），给 `facet harness matrix` 或 catalog 可选集。

## Guardrails

- 这层配的是 agent / catalog harness 名；`facet chat --harness <catalog-id>` 直接指名已装 harness（`dsh` / `acp` 是通用运行线）——别把 tide 通道别名当 facet catalog 名写进去。
- 不绕过 `facet harness` 手改 `~/.facet/harness.json`（0600）。
- 不在没跑 `facet harness list` 前断言当前生效值。

## Entry types

- **Vague / 模糊进入**：用户说「换豆包跑」没说哪层——从 `facet harness list` 现状推断，优先全局默认并报告影响的层。
- **Explicit / 明确点名**：用户说了「给 pack X 配 qwen」「按 agent 指定」——按点名层执行 `facet harness set --pack/--agent`。
