# facet-guide（千面（FACET）使用指南）

随包分发的七个技能（六个动词技能 + facet-core），教任何 harness 里的 AI 用 facet：装包、连 MCP、跑本地会话、选 harness、跨机对外入口（facet expose）、动作治理（facet governance：动作权限 + 模式化流程 + 人工审批），以及不开看板直接用 Facet Core。

## 源在哪

```
packs/facet-guide/
├── manifest.json                 # 包身份 + version + skills[] 清单
└── skills/
    ├── facet-install/SKILL.md
    ├── facet-connect/SKILL.md
    ├── facet-expose/SKILL.md
    ├── facet-chat/SKILL.md
    ├── facet-harness/SKILL.md
    ├── facet-governance/SKILL.md
    └── facet-core/SKILL.md
```

**正本只有这一份。** 装机副本是它的物化产物，不要直接改副本。

## 装机副本在哪

各 harness 的技能目录（`facet install` 写入 `<dotdir>/skills/<skill>/SKILL.md`）：

| target | 目录 |
|---|---|
| `claude-code` | `~/.claude/skills/` |
| `cursor` | `~/.cursor/skills/` |
| `codex` | `~/.codex/skills/` |
| `zcode` | `~/.zcode/skills/` |
| `gemini-cli` / `qwen` / `opencode` / `qoder` / `pi` / `openclaw` / `hermes` / `trae` / `workbuddy` | 各自的 `<dotdir>/skills/` |

本机实例：`~/.claude/skills/{facet-install,facet-connect,facet-expose,facet-chat,facet-harness,facet-governance,facet-core}/SKILL.md`（`~/.claude/skills` 下多为指向 `~/.agents/skills` 的链接；豆包等扫描 `~/.agents/skills`）。
项目级安装（`--project <dir>`）落在 `<dir>/<dotdir>/skills/`，不动用户级目录。

## 改完怎么同步

这两个 guide pack 是**第一方包**：市场里没有它们，CLI 也不接受本地路径安装。两条都实测过：

```
facet install facet-guide                 → {"ok":false,"error":"Agent not found: facet-guide …"}
facet install ./packs/facet-guide         → {"ok":false,"error":"Agent not found: ./packs/facet-guide …"}
```

它们随 CLI 打包在 `<facet 安装目录>/dist/guides/`，由 `facet connect`（`--no-guides` 可跳过）物化到各 harness。所以链路是四段：

```
packs/facet-guide/skills/*/SKILL.md        源（唯一正本，本文件所在）
        │ 发版：CLI 打包，packs/ 与 dist/guides/ 同构
        ▼
<facet>/dist/guides/facet-guide/…          随包快照
        │ facet connect（第一方指南自动装；或装完包后的重装）
        ▼
<dotdir>/skills/<skill>/SKILL.md           装机副本
```

- **上线**：发一版 `@finddatatechnology/facet`，`dist/guides` 随包带走；发版后 `facet connect`（或重装）即把新内容落到副本。
- **已装副本刷新（含所有 harness）**：升级 CLI 或发版后跑 `facet skills sync`（`--target <harness>` 可限定，`--json` 机器可读；缺省覆盖所有已装指南的 harness 与 `~/.agents/skills`），不必重新铸键。
- **未发版前只看不发**：在本机临时目录里复制一遍再逐字节比，验证源文件本身可无损落地（不碰真实副本）：

```bash
prev=$(mktemp -d)
for s in facet-install facet-connect facet-expose facet-chat facet-harness facet-governance facet-core; do
  mkdir -p "$prev/$s"
  cp "packs/facet-guide/skills/$s/SKILL.md" "$prev/$s/SKILL.md"
  diff -q "packs/facet-guide/skills/$s/SKILL.md" "$prev/$s/SKILL.md" && echo "$s ok"
done
```

- **核对随包快照落后多少**：`diff -rq packs/facet-guide <facet 安装目录>/dist/guides/facet-guide`（发版前有差异是正常的）。

## 版本约定

- **内容变更 ⇒ 必须 bump `manifest.json` 的 `version`**（语义版本，当前 1.14.0）。`version` 是装机方判断「要不要重装」的唯一信号；改了正文不 bump，等于分发面撒谎。
- **新增技能 ⇒ 同时改两处**：新建 `skills/<name>/SKILL.md`，并把 `<name>` 加进 `manifest.skills[]`。install 只装清单里列出的技能，漏登记 = 装了也看不见。
- 技能 frontmatter 的 `metadata.version` 跟包版本对齐，便于单文件排查。

## 与 Tide 的边界

facet 提供通用运行面与 `facet tide` 同源入口；Tide 的开发流程模板（`flow_template` / `tide flow list|show|summary|resolve`）及多开发模式（`facet mode list|show|validate|recommend|use`、`facet sprint *`、`/sprint` 看板）属于 Tide 域，由 `tide-guide` 维护。`facet-guide` 只保证 `facet tide flow …` 与 `tide flow …` 等价，不在通用 facet 技能里复制模式、文档模板或门禁语义；开发哲学与八模式选择见 `docs/tide/development-philosophy.md`，快速上手见 `docs/tide/development-modes-tutorial.md`。

## 内容纪律

- 技能里的每条示例命令都必须在真实 CLI 上可跑（`--help` 冒烟或 `--dry-run` 只读面），不接受 `Unknown option`。
- 同名 flag 在不同命令里语义不同的，必须在技能里显式点明（例：`facet chat --harness dsh|acp|<catalog-id>` vs `tide dispatch --harness <agent名>`）。
- 发布走 pack 发布通道（`facet publish packs/facet-guide/manifest.json`）；发布后市场目录的 SKILL.md 应与正本一致。
