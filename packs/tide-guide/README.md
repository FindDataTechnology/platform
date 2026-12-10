# tide-guide（潮汐使用指南）

随包分发的四个动词技能，构成 tide 的一整个循环：**dispatch（派波次）→ status / ask（看与追问）→ merge（gate pass 后收尾）**。

## 源在哪

```
packs/tide-guide/
├── manifest.json                 # 包身份 + version + skills[] 清单
└── skills/
    ├── tide-dispatch/SKILL.md    # 派一个 backlog 波次（含 --fleet / --repos / --runner）
    ├── tide-status/SKILL.md      # 波次与任务进度、gate 四态判读
    ├── tide-ask/SKILL.md         # 对 worker 续问（facet chat --resume）
    └── tide-merge/SKILL.md       # gate pass 后的合并收尾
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

本机实例：`~/.claude/skills/{tide-dispatch,tide-status,tide-ask,tide-merge}/SKILL.md`。
项目级安装（`--project <dir>`）落在 `<dir>/<dotdir>/skills/`，不动用户级目录。

## 改完怎么同步

这两个 guide pack 是**第一方包**：市场里没有它们，CLI 也不接受本地路径安装。两条都实测过：

```
facet install tide-guide                  → {"ok":false,"error":"Agent not found: tide-guide …"}
facet install ./packs/tide-guide          → {"ok":false,"error":"Agent not found: ./packs/tide-guide …"}
```

它们随 CLI 打包在 `<facet 安装目录>/dist/guides/`，由 `facet connect`（`--no-guides` 可跳过）物化到各 harness。所以链路是四段：

```
packs/tide-guide/skills/*/SKILL.md         源（唯一正本，本文件所在）
        │ 发版：CLI 打包，packs/ 与 dist/guides/ 同构
        ▼
<facet>/dist/guides/tide-guide/…           随包快照
        │ facet connect（第一方指南自动装；或装完包后的重装）
        ▼
<dotdir>/skills/<skill>/SKILL.md           装机副本
```

- **上线**：发一版 `@finddatatechnology/facet`，`dist/guides` 随包带走；发版后 `facet connect`（或重装）即把新内容落到副本。
- **未发版前只看不发**：在本机临时目录里复制一遍再逐字节比，验证源文件本身可无损落地（不碰真实副本）：

```bash
prev=$(mktemp -d)
for s in tide-dispatch tide-status tide-ask tide-merge; do
  mkdir -p "$prev/$s"
  cp "packs/tide-guide/skills/$s/SKILL.md" "$prev/$s/SKILL.md"
  diff -q "packs/tide-guide/skills/$s/SKILL.md" "$prev/$s/SKILL.md" && echo "$s ok"
done
```

- **核对随包快照落后多少**：`diff -rq packs/tide-guide <facet 安装目录>/dist/guides/tide-guide`（发版前有差异是正常的——当前随包的是 1.1.0，没有 `tide-merge`）。

## 版本约定

- **内容变更 ⇒ 必须 bump `manifest.json` 的 `version`**（语义版本，当前 1.2.0）。`version` 是装机方判断「要不要重装」的唯一信号。
- **新增技能 ⇒ 同时改两处**：新建 `skills/<name>/SKILL.md`，并把 `<name>` 加进 `manifest.skills[]`。install 只装清单里列出的技能——`tide-merge` 就是这么进 1.2.0 的。
- 技能 frontmatter 的 `metadata.version` 跟包版本对齐。

## 内容纪律

- 技能里的每条示例命令都必须在真实 CLI 上可跑：`tide dispatch` 用 `--dry-run`（建波次 + 报计划、不派发、会把波次关掉）当冒烟面，读命令用 `--json` 核结构。
- flag 归属别混：`tide dispatch --harness` 是 **agent 名**（`doubao`/`claude`），`tide ask --harness` 与 `facet chat --harness` 是**运行线**（`dsh`/`acp`）。技能里必须写明差异。
- 术语统一叫 **backlog 波次**，与台账 waveId（`backlog-<ts>`）和 `tide help` 一致。
- 发布走 pack 发布通道（`facet publish packs/tide-guide/manifest.json`）；发布后市场目录的 SKILL.md 应与正本一致。
