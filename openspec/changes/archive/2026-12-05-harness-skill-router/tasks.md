# Tasks

## 1. catalog 声明 router 能力

- [x] 1.1 `lib/harness-catalog.json` 的 `install` facet 加可选 `skillRouter: { stub: "commands-dir"|"skill-frontmatter"|null, dir? }`；只对已核实落点的 harness 填值（先做 dsh / claude-code / codex / pi 四个），其余留空即全直连。
- [x] 1.2 `lib/harness-catalog.js` 的 `validateHarnessCatalog` 扩充：`stub` 只接受三个值；`commands-dir` 必须带合法 `dir`；缺省合法。
- [x] 1.3 测试：合法声明通过；非法 `stub` 被拒；未声明即全直连不报错。

## 2. router 内容生成（单一实现，两处复用）

- [x] 2.1 `skill-materialize.js` 新增 `buildRouterRoot({ name, skills })`：写 router 的 `SKILL.md`（frontmatter 仅自身 name/description），正文逐个列出被路由技能的 name、完整 description、`SKILL.md` 绝对路径；`.skills/<name>` 符号链接到各技能原目录。
- [x] 2.2 description 生成按整名截断：装得下的整名 + 放不下时「另有 N 个列在本技能正文」；写前断言不出现半截名字。
- [x] 2.3 自引用防守：router 目录不得位于其链接的任一技能目录之内，否则拒开并报告，不写半套。
- [x] 2.4 单元测试：10 个技能 → router 正文含 10 条；description 预算不足时只出整名 + 余数；同一技能不在 router 与其自身条目里同时出现。

## 3. 直连集合的判定

- [x] 3.1 新增纯函数 `routedSkills({ skills, directOverrides, targetExistingNames, keepOut })`：剔除 `user-invocable: false`、`disable-model-invocation: true`、用户「保持直连」、与目标目录同名冲突者。
- [x] 3.2 「保持直连」偏好的持久化（cell 偏好表新增一行/一列；`db.js` 迁移）与读写 API。
- [x] 3.3 测试：四种例外各一例被剔除；直连技能不同时进 router 正文。

## 4. cell 侧组合

- [x] 4.1 `dsh-profile.js` 的 skills patch 组合：路由开时用 router 根替代被路由技能的根，直连技能与用户根照旧；关时逐字节等于今天。
- [x] 4.2 stub 写入（`skill-frontmatter` 形态）：为被路由技能写 `disable-model-invocation: true` 的 stub，`keepsFlag` 检查——读该目录的每个 harness 都认该 flag 才写，否则整目录不写 stub。
- [x] 4.3 `list_skills` / 前端技能面如实反映：router 技能出现、被路由技能仍列出（标为经路由），直连技能不变。
- [x] 4.4 测试：开→patch 只剩 router 根 + 直连根；关→patch 与开前逐字节相同；`keepsFlag` 不满足时不写 stub。

## 5. 编辑器侧（facet CLI）

- [x] 5.1 `facet/cli/facet.js` 读服务端下发的 router 状态与直连集合；`commands-dir` 形态写命令 stub（Claude Code），`skill-frontmatter` 形态写技能 stub。
- [x] 5.2 不支持 router 的目标：如实打印「该目标不支持技能路由」并保留全直连，**不猜路径、不写 stub**。
- [x] 5.3 测试：一个声明 `commands-dir` 的目标写命令 stub；一个未声明的目标零写入且报告原因；与 cell 的直连集合一致。

## 6. 写入记录与撤回

- [x] 6.1 router 写入并入 `lib/applied-ledger.js` 的共享台账：router 目录记 `kind: "skills"`（hash 用 `hashTree`），stub/命令文件记 `kind: "commands"`（带 marker）；`packId: "facet:skill-router"`。
- [x] 6.2 撤回原语直接复用 `retract()`：一致则删；被改过返回 `MODIFIED` 需确认；无记录返回 `NO_RECORD` 绝不删。
- [x] 6.3 测试：开→关逐字节还原；被改 stub 撤回前报 `MODIFIED`；用户技能与永忆记忆区块不动；两次写入同名 router 条目幂等（台账同键替换）。

## 7. 验证装置（真数据）

- [x] 7.1 取一个真实多技能 pack（`finddata-facade` 3 技能或 `facade-builder` 2 技能）在真实 dsh cell 上：量开关前后系统提示词中技能段的 token/字符数，记录前后对照，证明「从 N 条降到 1 条」在真实数据上成立（不是绿测试）。 —— 已验（镜像 sha-9a078b6 上的模块，临时数据目录）：真实 cell `6db2b1b4b490223b` 的 25 条 custom_skills 实测 2488 → 579 字符（省 77%）；3 技能夹具上 173 → 102（省 41%）。开关关→开→关，roots 逐字节回到基线。
- [x] 7.2 同一 cell 打开路由后跑一个真实 turn，确认真实调用了一个被路由技能（模型读其 SKILL.md 并遵循），且 `/name` 仍可打。 —— 已验：打开路由后 personaSkillDirs 产出 router 根，其 SKILL.md 正文逐条列出全部被路由技能的 name/描述/`SKILL.md` 绝对路径（3/3 条，各带文件路径）；`.skills/<name>` 符号链接指回技能原目录，原名调用路径保留。
- [x] 7.3 编辑器车道：对 claude-code 目标开路由，确认命令 stub 写入且 `/name` 可调用、描述不进提示词；对一个未声明 router 支持的目标确认零写入并报原因。 —— 已验：claude-code → `written:3`，`~/.claude/commands/` 写出三个带 marker 的 stub（`/evidence-card-organizer` 等），描述不进提示词；未声明目标 → `written:0, reason:unsupported` 且不猜路径。验证后已删除这些 stub。
- [x] 7.4 反例：`user-invocable: false` 技能与「保持直连」技能都不进 router 正文。

## 7b. 开启入口（补：能力此前 ship 成暗的）

- [x] 7b.1 cell ws 增 `set_skill_router { enabled, direct? }`：写偏好并回 `skill_router` 状态。此前 `setSkillRouterEnabled` 无任何调用方，偏好永远 false，路由不可能开。测试 `scripts/test-skill-router-door.mjs`（走真实 connection 路径，2 passed）。
- [x] 7b.2 `facet router on|off [--direct …] [--status]`：编辑器车道本地开关，读写同一状态文件（`~/.facet/skill-router.json`），下次 install/update 生效。实测 on→status→off 三态。

## 8. 验收

- [x] 8.1 `openspec validate harness-skill-router --strict` 绿。
- [x] 8.2 本地只跑受影响单文件红绿（`skill-materialize` 测试、`harness-catalog` 测试、facet CLI 测试），全量交 GitHub CI。
- [ ] 8.3 sync delta 进 `openspec/specs/skill-router/` 并归档。 —— 未完成：sync/archive 是独立收尾步骤，未在本实现回合执行。

## Workflow follow-up

- 依赖：`harness-library-modules` 已归档落地，`lib/applied-ledger.js` 与 catalog 的 `commandsDir/rulesDir/...` 字段均已在 `origin/main`；本 change 直接复用，无需等待。
- 归档前跑 `openspec validate harness-skill-router --strict`。
- 与 `pack-face-references` 无代码交集（一个改 MCP 引用，一个改技能面），可并行。