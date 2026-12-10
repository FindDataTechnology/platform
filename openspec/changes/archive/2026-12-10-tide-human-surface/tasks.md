# Tasks

## 1. CLI 人读渲染层

- [x] 1.1 `waveSummary()` 增加 `changes[]`：从 `listTaskLedger(waveId)` 归并 `changeId` 与 `card.title`（title 缺省回退 changeId）；`status --json` 输出含该字段 — **verify**: `node scripts/tide.mjs status --json | jq -c '.waves[] | select(.waveId=="backlog-1796902416147") | .changes'` → `[{"changeId":"facet-components","title":"facet-components"}]`（注意路径是 `.waves[]`，不是 `.[0]`）
- [x] 1.2 `status` 人读行改为「change 名 → counts → 状态 → 内部 id/fleet 括号」 — **verify**: 真实台账上 `node scripts/tide.mjs status` 输出 `facet-components  ready=1/1  [closed]  (backlog-1796902416147 · tide-backlog)`，行首是 change 名、波次 id 在行尾括号
- [x] 1.3 `list` 人读行改为「change 名 ✓/· [status] gate=<verdict> (taskId)」 — **verify**: `node scripts/tide.mjs list --wave backlog-1796902416147` → `  facet-components  · [ready]  gate=unknown  (bl-facet-components)`
- [x] 1.4 `show` 人读模式输出摘要头（任务名/状态/gate 人话/下一步/runCwd）+ 折叠事件（默认最近 10 条）；裸 JSON 仅 `--json` — **verify**: `node scripts/tide.mjs show bl-facet-components` 首屏无裸 JSON，含「下一步:」「runCwd:」「事件: 共 11 条，显示最近 10 条」
- [x] 1.5 `status` / `list` 人读默认最近 10 波次，`--all` 全量，`--json` 不受影响 — **verify**: 默认 10 行波次 + 一行提示；`--all` 全量（台账当前 38 个，会继续长）；`--json` 的 `waves.length` 恒等于总数

## 2. CLI 回归测试

- [x] 2.1 新增 `scripts/tide.test.mjs`（node --test）：三个帮助用例（tide help / 无参 / 未知子命令）真调 wrapper 取退出码与输出 — **verify**: 全绿（23/23）；负例已实测——把 `scripts/tide.mjs` 打坏（注入 `Dynamic require of "fs"` 抛错）后重跑，三个帮助用例逐个红（`pass 8 / fail 15`），恢复后全绿
- [x] 2.2 新增渲染函数单测：`waveSummary.changes[]` 归并、限量 `--all` 逻辑、人读行格式断言 — **verify**: `node --test scripts/tide.test.mjs` 23/23 全绿；三个负例夹具（重复 change、空 task/不可读台账、12 波次超窗）各有独立断言
- [x] 2.3 把 `tide.test.mjs` 接入 paas-tide CI 入口（package.json scripts + workflow step） — **verify**: `npm run test:tide` 可跑（23/23）；CI 单元车道经 `scripts/test-tide.mjs` 三行转发件自然带上（`scripts/unit-shard.mjs --list-runnable` 列出 `scripts/test-tide.mjs`，车道只认 `test-*.mjs`）。**workflow 文件未改**（本 change 只允许改点名文件，`.github/workflows/*` 不在其中）——车道已覆盖，不需要新增 step

## 3. Skill 人面改写

- [x] 3.1 `tide-merge/SKILL.md` 压到 ≤60 行：人话「能不能合」+ 合并四步 + 四条 git 纪律；`assertMergeAllowed` / `MERGE_REQUIRES_CONDUCTOR` / `env_gated_pending` / 配对语义搬 `references/merge-internals.md` — **verify**: 正文 60 行；黑名单零命中；references 含三态判定表、四检查、放行规则、`unpaired_cross_repo`
- [x] 3.2 `tide-status/SKILL.md` 压到 ≤45 行：三条命令 + 新输出样例 + 三种处置；gate 四态表、四检查项、queueHealth、并行度三要素搬 `references/gate-verdicts.md` — **verify**: 正文 45 行；黑名单零命中；样例行逐字等于实跑
- [x] 3.3 `tide-dispatch/SKILL.md` 压到 ≤60 行：三件派前确认 + 最小命令 + 何时别用 tide；runner/fleet/pairing/capacity 三要素搬 `references/dispatch-internals.md` — **verify**: 正文 44 行；全部 flag 说明在 references 可查
- [x] 3.4 `tide-ask/SKILL.md` 微调：样例按新 CLI 输出更新，正文保持 ≤30 行 — **verify**: 正文 30 行；`tide show` 样例与实跑一致（`facet-components  · [ready]  (bl-facet-components)` 等逐字命中）
- [x] 3.5 正文末行加统一指针「内部判定/flag 全表见 references/*.md（agent 用）」 — **verify**: 四份 SKILL.md 均含该指针（测试断言）

## 4. 安装漂移闸

- [x] 4.1 新增 `scripts/check-tide-skill-sync.mjs`：逐文件 hash + frontmatter version 比对 `packs/tide-guide/skills/tide-*` 与安装副本（默认 `~/.claude/skills/tide-*`），漂移打印修复命令 — **verify**: 改前实测报 12 项漂移（pack 1.4.0 / 装 1.2.0，四份内容 + 版本 + 缺 references），exit 1，指名文件并给 `node scripts/check-tide-skill-sync.mjs --fix`
- [x] 4.2 负例自证测试：临时改一个安装副本字节 → 脚本必红；恢复 → 全绿 — **verify**: `node --test scripts/tide.test.mjs` 里 4 个 sync 用例全绿，含「改一字节」「version 漂移」「缺 references」「多出 stray 文件」四种夹具 + `--fix` 收敛
- [x] 4.3 重装 pack 同步安装面 — **verify**: `node scripts/check-tide-skill-sync.mjs --fix`（物化 8 个文件）后再跑退出码 0，四份 hash/version 全一致。**不用 `facet install tide-guide`**：第一方 guide pack 不在市场（实测 `Agent not found`，见 `packs/tide-guide/README.md`），且 `facet connect` 那条路只写 `SKILL.md`、不落 `references/`——`--fix` 是发版前的等价重装

## 5. 契约验证与分发

- [x] 5.1 `openspec validate tide-human-surface --strict` — **verify**: 退出码 0，`Change 'tide-human-surface' is valid`
- [x] 5.2 在真实台账上逐命令对拍正文样例（`tide status` / `list` / `show` / `help`） — **verify**: 脚本逐行比对三份技能里 ```text 样例与实跑输出，`mismatches: 0`（`runCwd` 行按前缀匹配，机器路径不同属正常）
- [x] 5.3 重切 dist-opensource snapshot，bump `@finddatatechnology/facet-tide` patch 版本 — **verify**: `node scripts/build-facet-tide.mjs` → `built dist-opensource/facet-tide (26 files)`；`dist-opensource/facet-tide/package.json` version `0.2.2`；`scripts/tide.mjs` 与 dist 内副本 `cmp` 一致。**skill pack 不随这个包发**（它随 `facet` 的 `dist/guides`），所以「同步 skill pack」在 5.4 + 4.3 完成
- [x] 5.4 bump `tide-guide` pack version（manifest.json + 四份 SKILL.md frontmatter） — **verify**: manifest 1.4.0 = 四份 frontmatter `metadata.version`（测试 `manifest and the four frontmatter versions are one number` 断言）
- [x] 5.5 更新 CHANGELOG：人读面变更（CLI 身份、skill 分层、漂移闸） — **verify**: `CHANGELOG.md` 新增 `## [Unreleased]` 段落，含 Added/Changed/Fixed 三类条目

## Workflow follow-up

- `facet/cli/facet.js` 的并行会话改动**没有**落在本 worktree（`git status` 干净），本 change 未碰它；`scripts/tide.test.mjs` 在此树上全绿。合入后若那条线收口带来 bundle 变化，重跑 `node --test scripts/tide.test.mjs` 即可。
- gate `pass` 后由 conductor 走 `tide-merge`，合并到 integrate/tide 基线。
