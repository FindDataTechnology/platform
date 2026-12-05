# Design

动机见 `proposal.md`；行为契约见 `specs/skill-router`。这里只记实现形状与决定。

## Context

- **dsh 已具备的两个原语**（`skill-invocation` spec 钉过、`skill-materialize.js` 已实现）：
  - `disable-model-invocation: true` 的技能：斜杠命令仍可打，但 description 不进模型提示词。
  - `whenToUse` / `user-invocable` / `metadata` 会在物化时原样重新发出。
  这两点让 cell 侧的 router 不需要新运行时能力，只需换「技能根怎么组合」。
- **技能面组合位置**：`dsh-profile.js` 的 skills patch（`SKILLS_PATCH_PATH`）列出若干根目录；`skill-materialize.js` 的 `buildPersonaSkillsRoot` / `buildCustomPresetSkillsRoot` 为每个 pack 角色/自定义预设生成一个根（符号链接到各技能目录）。今天「每个技能一条」就是这些根被逐个列出。
- **编辑器车道**：`facet/cli/facet.js` 直接把技能目录写进 `~/.claude/skills` 等；它不经过 dsh。magpie 在 Claude Code 上还额外写 `commands/<name>.md`（命令目录），因为 Claude Code 的技能目录不接受「仅用户可调用」而不进提示词。
- **applied 台账在途**：`harness-library-modules`（30 任务，未开工）会建 `~/.facet/applied.json`。本 change 需要在它之前能跑，因此先自带记录，落地后并入。

## Goals / Non-Goals

**Goals**

- 开关打开时，系统提示词里的技能 description 从 N 条降到 1 条。
- dsh 与做得到的编辑器目标上，被路由技能仍可 `/name` 调用。
- 关闭或撤回后逐字节还原。

**Non-Goals**

- 不改技能内容；不合并技能；不做技能内代码执行。
- 不做跨 harness 的技能同步。
- 不改 pack manifest。

## Decisions

### D1 — router 是「一个根」，不是「一个开关改了过滤逻辑」

在 `skill-materialize.js` 加一个 `buildRouterRoot(name, routedSkills)`：在 `custom-skills/router/<slug>/` 下写一个 router 技能的 `SKILL.md`，并在 `.skills/<name>` 下用符号链接指向被路由技能各自的原目录（与 `buildPersonaSkillsRoot` 同形，magpie 的 `routerDir` 同构）。

`dsh-profile.js` 组合 skills patch 时：路由开 → 用 router 根**替代**被路由技能的各个根；直连技能与无人管的用户技能仍然逐根列出。这样「提示词里几条描述」由「列了几个根」直接决定，不需要在提示词生成侧再过滤。

**替代方案**：保留所有根、只把被路由技能的 `disable-model-invocation` 改成 true。被否——那等于把所有技能都变成 stub，`/name` 全都要写 stub，反而更多写面；且若某技能本来就该直连，改它的 frontmatter 是覆盖用户声明。

### D2 — 符号链接 + 链接环（cycle）防守

库目录本身可能被别的 agent 共享（例如 `~/.claude/skills` 也是 dsh 的根）。router 目录里链接的是**技能目录**，不是再嵌一个 root；`readdirSync` 不会递归子目录，所以不会形成环。但需要在写入前检查：router 目录不得位于它链接的任一技能目录之内（否则自引用）。检查失败即拒开路由并报告，不写半套。

### D3 — stub 由 catalog 能力驱动，不由 harness 名硬编码

`lib/harness-catalog.json` 的 `install` facet 加可选 `skillRouter` 字段：

```
skillRouter: { stub: "commands-dir" | "skill-frontmatter" | null, dir?: "~/.claude/commands" }
```

- `commands-dir`：stub 写成一个命令文件（Claude Code 形态）。
- `skill-frontmatter`：stub 写成技能目录里一个 `disable-model-invocation: true` 的 `SKILL.md`（dsh / Codex / Pi 形态）。
- `null` / 缺省：该 harness 全直连。

**为什么不用 harness 名判断**：落点随 harness 版本漂移（magpie 自己的文档就列了几十个会漂的路径）；catalog 已有的 `verified` 纪律正是为此存在。新增字段后，落点由「已核实」的 catalog 条目声明，而不是散落在 CLI 的 if-else 里。

dsh 的 `skill-frontmatter` 还需要一个「只有该 harness 读这个目录」的检查：如果同一技能根被一个不认 frontmatter 的 harness 也读了（例如某版本 Claude Code 读 `~/.dsh/skills`），stub 会把描述推进那个 harness 的提示词，等于路由失效。判定同 magpie 的 `slashFor`/`keepsFlag`：只有当读该目录的每个 harness 都认这个 flag 时才写 stub，否则该目录整体不写 stub（保留直连）。

### D4 — 直连例外在组合时计算，不落成状态

「哪些技能直连」每次组合时由三处输入算出：技能自身 frontmatter（`user-invocable: false` / `disable-model-invocation: true`）、用户显式「保持直连」标记、与该 harness 既有同名条目冲突。
前两者是持久真源（技能 frontmatter 与一个 cell 级偏好表），第三者是运行态（读目标目录当场判断）。**不物化「router 成员表」到磁盘**——那会与技能增删漂移。

### D5 — 编辑器的 router 与 cell 的 router 是两个写面、一套规则

cell 侧改 skills patch；CLI 侧写目标目录。二者共用 `buildRouterRoot` 的内容生成（同一段 router 正文与截断规则），但落点各自按 catalog 声明。CLI 侧的「保持直连」沿用同一个 cell 偏好（从服务端读），避免同一技能在两处一个路由一个直连。

### D6 — 写入记录走共享 applied 台账

`harness-library-modules` 已归档落地：`lib/applied-ledger.js` 提供 `record()` / `retract()` / `list()`，单写者 + 原子写 + lastgood，`LEDGER_KINDS` 为 `skills|instructions|commands|rules|subagents`。

router 写入因此并入这一本账，MUST NOT 另起第二本：

- router 技能目录：`kind: "skills"`，`path` = router 目录，`hash` = `hashTree(dir)`（`retract` 对 skills 直接删目录）。
- stub 与命令文件：`kind: "commands"`，`path` = 文件，`marker` 必填（台账要求非 skills 类型带 marker；stub 本身就是单个文件，用一条覆盖全文的区块标记即可满足形状与撤回语义）。
- `packId` / `version`：router 不是 pack 产物，填 `packId: "facet:skill-router"`、`version` 取 router 内容版本（内容变更即 bump），使台账的「来源」字段仍能回答「这串字节是谁写的」。

## Risks / Trade-offs

- **router 正文可能被模型忽略** → 正文里对每个技能给完整 description 与绝对路径，并在首段写明「需要某个技能时先读它的 SKILL.md」。真实 turn 验收（见 tasks）。
- **描述预算按整名截断可能挤掉长名字的技能** → 与 magpie 同策略：先保整名，再交代余数；证书在正文里，不影响实际可用。
- **共享目录导致 stub 泄漏进别的 harness 的提示词** → D3 的 `keepsFlag` 检查，宁可不写 stub 也不写坏。
- **与 applied 台账重复记账** → 不另起账（D6）：router 目录记 `skills`、stub 记 `commands`，与 pack 模块写入同一本账、同一把锁。
- **开关是 cell 级**（不是每会话） → 与 magpie 一致（`skillRouter` 是本机偏好）；每会话粒度没有证据支持，不做。

## Migration

无 DB 迁移。技能面在下次 dsh 启动时重建（`rebuildFromDb` 已有幂等重建）。开关默认关，上线后无任何既有 cell 行为变化；打开即生效，关闭即还原。

## Open Questions

- 「保持直连」标记放 cell 偏好表还是技能行上？两者都能读；倾向前者（技能行属于 pack 内容，不该塞订阅者偏好）。可等实现时按 `db.js` 现有列决定，不影响契约。
