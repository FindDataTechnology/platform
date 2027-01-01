# tide-guide（潮汐使用指南）

随包分发**十五份技能**：从装完自检（`tide-onboard`）、存量项目 Tide 化（`tide-adopt`）、目标对齐与分道（`tide-goal`）、全流程编排（`tide-flow`）、调研与蓝图（`tide-explore`），到派发一个 backlog 波次（`tide-dispatch`）、看进度与追问（`tide-status` / `tide-ask`）、gate pass 后收尾合并（`tide-merge`）；以及多开发模式与并行 Workstream（`tide-sprint`：8 个内置模式 `fast-sprint`/`bdd`/`spec-driven`/`ddd`/`discovery`/`tdd`/`hybrid`/`solution-design`，Mode 声明 orchestration 编排策略，Workstream 固定 mode 快照按领域并行且共享全局 18 槽与串行落地锁，只有 batch 策略的 Run 才叫 Sprint，支持模式实验 verdict/report/apply、阶段覆盖、18 槽并发自动集成落地与 `/sprint` 看板）、CI 证据映射（`tide-evidence`）、岗位对话（`tide-role`）、harness 配置（`tide-harness-usage`）、改编制（`tide-pack-change`）与统一 RBAC 接入（`rbac-onboarding`）。规范/范式变更（Ability 规范、领域范式、蓝图）走 `tide-flow` 的 `references/durability.md`：spec 只发新版本并重锁，artifact 只按计划重建 stale。

`SKILL.md` 是**人读面**（一般 ≤60 行：何时用 → 一条命令 → 真实输出 → 人会犯的错 → 失败怎么办；各技能预算见 `scripts/tide.test.mjs` 的 `LIMITS`）；agent 才需要的判定枚举、flag 全表、JSON 形状、故障排查在对应技能的 `references/`。

## 源在哪

```
packs/tide-guide/
├── manifest.json                     # 包身份 + version + skills[] 清单 + capabilities/i18n
└── skills/
    ├── tide-onboard/                 # 装完第一站：入口三级探测 → 体检 → 档位与下一步
    ├── tide-adopt/                   # 存量项目 Tide 化：审计 L0–L4 / 迁移计划 / 安全 bootstrap / 逐批回补
    ├── tide-goal/                    # 目标对齐与分道（deep/demo/fix）
    ├── tide-explore/                 # 调研与蓝图共创（目标契约三件套）
    ├── tide-flow/                    # 三车道流程编排 + 内置 flow_template
    │   └── references/durability.md  # 资产耐久性：spec 版本锁 / artifact 增量重建 / 范式迁移
    ├── tide-sprint/                  # 开发模式插件 / fast-sprint 快捷开发模式
    │   └── references/sprint-internals.md
    ├── tide-dispatch/                # 派一个 backlog 波次（含 --fleet / --repos / --runner）
    │   └── references/{acceptance-writing,dispatch-internals,execution-modes,harness-matrix,harness-routing}.md
    ├── tide-status/                  # 波次与任务进度、gate 判读
    │   └── references/gate-verdicts.md
    ├── tide-ask/                     # 对 worker 续问（facet chat --resume）
    │   └── references/ask-internals.md
    ├── tide-merge/                   # gate pass 后的合并收尾
    │   └── references/merge-internals.md
    ├── tide-evidence/                # CI 原始材料 → 受管映射 → verify 证据
    ├── tide-harness-usage/           # harness/模型/凭证使用
    │   └── references/usage-internals.md
    ├── tide-role/                    # 与特定岗位对话
    ├── tide-pack-change/             # 改编制本身：template → cast --check → 真铸 → 发布前闸
    │   └── references/pack-change-internals.md
    └── rbac-onboarding/              # 统一 RBAC 接入/维护
```

**正本只有这一份。** 装机副本是它的物化产物，不要直接改副本。

## 装机副本在哪

各 harness 的技能目录（`facet install` / `facet connect` 落整棵技能树：`<dotdir>/skills/<skill>/SKILL.md` + `references/**`）：

| target | 目录 |
|---|---|
| `claude-code` | `~/.claude/skills/` |
| `cursor` | `~/.cursor/skills/` |
| `codex` | `~/.codex/skills/` |
| `zcode` | `~/.zcode/skills/` |
| `gemini-cli` / `qwen` / `opencode` / `qoder` / `pi` / `openclaw` / `hermes` / `trae` / `workbuddy` | 各自的 `<dotdir>/skills/` |

本机实例：`~/.claude/skills/{tide-*,rbac-onboarding}/`（整棵树；本机多 harness 复用 `~/.agents/skills/` 下的技能树）。项目级安装（`--project <dir>`）落在 `<dir>/<dotdir>/skills/`，不动用户级目录。

## 改完怎么同步

这两个 guide pack 是**第一方包**：市场里没有它们，CLI 也不接受本地路径安装。两条都实测过：

```
facet install tide-guide                  → {"ok":false,"error":"Agent not found: tide-guide …"}
facet install ./packs/tide-guide          → {"ok":false,"error":"Agent not found: ./packs/tide-guide …"}
```

它们随 CLI 打包在 `<facet 安装目录>/dist/guides/`，由 `facet connect`（`--no-guides` 可跳过）物化到各 harness。所以链路是四段：

```
packs/tide-guide/skills/*/**              源（唯一正本，本文件所在；整棵技能树）
        │ 发版：CLI 打包，packs/ 与 dist/guides/ 同构
        ▼
<facet>/dist/guides/tide-guide/…           随包快照（整棵树）
        │ facet connect（第一方指南自动装；或装完包后的重装）
        ▼
<dotdir>/skills/<skill>/…                  装机副本（整棵树：SKILL.md + references/**）
```

- **上线**：发一版 `@finddatatechnology/facet`，`dist/guides` 随包带走；发版后 `facet connect`（或重装）即把新内容落到副本。
- **已装副本刷新（含所有 harness）**：升级 CLI 或发版后跑 `facet skills sync`（`--target <harness>` 可限定，`--json` 机器可读；缺省覆盖所有已装指南的 harness 与 `~/.agents/skills`），不必重新铸键。装完可用 `node scripts/check-tide-skill-sync.mjs --pack packs/tide-guide --installed <dir>` 逐目录复验。
- **未发版前就同步（源树做法）**：`node scripts/check-tide-skill-sync.mjs --fix` 把整棵技能树（`SKILL.md` + `references/**`）逐字节物化到安装副本，并删掉源里已不存在的残留文件。

```bash
node scripts/check-tide-skill-sync.mjs          # 逐文件 hash + version 比对，漂移则 exit 1 并给修复命令
node scripts/check-tide-skill-sync.mjs --fix    # 物化（离线重装）；再跑一次应 exit 0
node scripts/check-tide-skill-sync.mjs --json   # CI/脚本面：{ok, violations[], fixed[]}
```

**为什么 `--fix` 而不是 `facet install`**：guide pack 是第一方包，市场里没有它（上面两条实测）。1.6.0 起 `facet connect` 落**整棵技能树**（`SKILL.md` + `references/**`）；更早的 CLI 只写 `SKILL.md`，`references/` 得靠 `--fix` 补。所以发版前用 `--fix`（即时同步，不依赖发版），发版后 `facet connect` 即整棵落地，两者不冲突。

- **未发版前只看不发**：在本机临时目录里复制一遍再逐字节比，验证源文件本身可无损落地（不碰真实副本）；技能清单从 manifest 读取，避免技能增删后清单过期：

```bash
prev=$(mktemp -d)
for s in $(node -e "for (const s of require('./packs/tide-guide/manifest.json').skills) console.log(s.name)"); do
  mkdir -p "$prev/$s"
  cp -R "packs/tide-guide/skills/$s/." "$prev/$s/"
  diff -rq "packs/tide-guide/skills/$s" "$prev/$s" && echo "$s ok"
done
```

- **核对随包快照落后多少**：`diff -rq packs/tide-guide <facet 安装目录>/dist/guides/tide-guide`（发版前有差异是正常的——随包快照停在发版那一刻的版本）。

## 版本约定

- **内容变更 ⇒ 必须 bump `manifest.json` 的 `version`**（语义版本，当前 1.69.0）。`version` 是装机方判断「要不要重装」的唯一信号。
- **新增技能 ⇒ 同时改三处**：新建 `skills/<name>/SKILL.md`，把 `<name>` 加进 `manifest.skills[]`，再补 `manifest.i18n.en.skills[<name>]`；同时补同包能力目录 `manifest.capabilities[]`。install 只装清单里列出的技能——`tide-merge` 进 1.2.0、`tide-onboard` 进 1.6.0、`tide-sprint` 进 1.18.0 都是这么做的。
- 技能 frontmatter 的 `metadata.version` 跟包版本对齐；`scripts/check-tide-skill-sync.mjs` 把这条做成红灯，四处版本不一致即违例。
- `manifest.skills[].description` 与对应 `SKILL.md` 的 frontmatter `description` 保持一致（触发面是同一句话）。

## 内容纪律

- **正文写给人看**：`SKILL.md` 只留「何时用 → 一条命令 → 真实输出 → 人会犯的错 → 失败怎么办」，行数预算见 `scripts/tide.test.mjs` 的 `LIMITS`（tide-status ≤45、tide-ask ≤30、tide-sprint ≤62 等）；`assertMergeAllowed` / `MERGE_REQUIRES_CONDUCTOR` / `env_gated_pending` / `TIDE_SESSION_MAX` / `pairId` / `queueHealth` 这类内部术语只准出现在 `references/`。`node --test scripts/tide.test.mjs` 会同时扫行数与黑名单。
- 技能里的每条示例命令都必须在真实 CLI 上可跑：`tide dispatch` 用 `--dry-run`（建波次 + 报计划、不派发、会把波次关掉）当冒烟面，读命令用 `--json` 核结构；人读样例按实跑输出抄，change 名在前、内部 id 在行尾括号。`facet sprint plan` 同样支持 `--dry-run`，开发模式用 `facet mode list|show|validate|use` 核对。
- flag 归属别混：`tide dispatch --harness` 是 **worker 通道名**（`doubao`/`claude` 等，未配置时内建 `dsh`；运行线用 `--runner facet|acp`，`--facet-harness` 是驱动不读取的兼容位），`tide ask --harness` 收 harness / 通道名（不限于 `dsh|acp`，缺省取 `FACET_HARNESS` 或配置 priority），`facet chat --harness` 收 `dsh|acp|<catalog-id>`（catalog 里已装 ACP 入口的 harness 名）。技能里必须写明差异。
- 术语统一叫 **backlog 波次**，与台账 waveId（`backlog-<ts>`）和 `tide help` 一致；快速迭代面统一叫 **开发模式插件 / Sprint**（`facet sprint` + `modes/<id>/mode.json` + `/sprint` 看板；默认模式 `fast-sprint`，其余内置模式为 `bdd`/`spec-driven`/`ddd`/`discovery`/`tdd`/`hybrid`/`solution-design`），不要混称为波次。
- 发布走 pack 发布通道（`facet publish packs/tide-guide/manifest.json`）；发布后市场目录的 SKILL.md 应与正本一致。