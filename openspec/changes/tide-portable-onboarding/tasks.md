# Tasks

> 本文件是 `tasks.yaml` 的人读投影；复选框由 gate/收尾按台账回填，实施者不得靠勾框冒充交付。
> 验收判据的机器形态在 `tasks.yaml` 的 `acceptance`；正文给「做什么 + 怎么验」。

## 1. tide-guide 技能面

- [x] 1.1 技能面一次落齐：新增 `packs/tide-guide/skills/tide-onboard/SKILL.md`（入口三级探测、doctor/harness list 体检、三档表与下一步、失败怎么办；≤60 行正文）；`packs/tide-guide/manifest.json` 增 `skills[]` 条目与 `i18n.en.skills` 描述、`version` 1.5.0 → 1.6.0；六份 `SKILL.md` 的 `metadata.version` 全部跟到 1.6.0（含新技能）；五份既有技能各加「第 0 步：入口自检」一行（指向 `tide-onboard`，声明 `tide` 不在 PATH 时的等价前缀）；`packs/tide-guide/README.md` 技能树与版本约定同步 — **verify**: `node -e` 断言 manifest 含 `tide-onboard` / en 描述 / 版本非 1.5.0；`node --test facet/cli/guides-alignment.test.mjs`（manifest↔目录↔`metadata.version` 全对齐）
- [x] 1.2 `tide-dispatch/references/dispatch-internals.md` 的 flag 缺省表按实现修正：`--harness` 缺省由 `resolveHarness` 决定（无显式/配置时内建 `dsh`）；`--facet-harness` 当前实现未读取 — **verify**: 文件含「内建 dsh」；行文不再把 `--harness` 缺省写成 `doubao`

## 2. facet 安装与引导面

- [x] 2.1 `facet/cli/facet.js`：抽三个纯函数 `tideEntryLadder`（`tide` → `facet tide` → `npx …`）、`onboardingNextSteps`（下一步块文案）、`doctorTideRow`（doctor 咨询行）；`connectRun` 在第一方指南落地后打印下一步块；`doctorRun` 增「tide 入口」咨询行；`installFirstPartyPack` 改落整棵技能树（`SKILL.md` + `references/**` + `skill.files`，复用 `writeSkillTree`/`copySkillAux`） — **verify**: `facet/cli/facet.js` 含三个导出与 `copySkillAux`；`node --test facet/cli/facet-onboarding.test.mjs`
- [x] 2.2 `scripts/build-facet-cli.mjs`：dist/guides 快照拷贝整棵技能树（`references/**`），不再只拷 `SKILL.md` — **verify**: 构建脚本对每个 guide 技能复制 `references` 目录；产物里能读到 references

## 3. 测试

- [x] 3.1 新增 `facet/cli/facet-onboarding.test.mjs`：三级别名表、下一步文案含 `facet doctor`/`tide status`/`tide-onboard`、doctor 行三态、`installFirstPartyPack` 在临时目录落 `references/**` — **verify**: `node --test facet/cli/facet-onboarding.test.mjs` 全绿
- [x] 3.2 `facet/cli/guides-alignment.test.mjs` 增断言：`manifest.skills[]` 与 `skills/` 目录含新技能一一对应；六份技能 `metadata.version` 等于 manifest 版本；每份 tide-guide 技能含入口自检或指向 `tide-onboard`；`tide-onboard` 正文含三档表 — **verify**: `node --test facet/cli/guides-alignment.test.mjs` 全绿，且人为删一行会红

## 3.3 同源缺省（用户原则：tide 必须本地优先）

- [ ] 3.3 `web/src/pages/TideBoardPage.tsx` 的 `boardUrlOf`：config.tideBoardUrl 为空时退到**同源相对路径**（facet 自己就提供 /api/tide/tasks——本地 `facet dashboard` 场景零配置可看台账）。两种「未连接」必须分开：①同源可探（facet 自己服 SPA 时 default 相对路径，直接 fetch）；②真未配置（platform 宿主而 tideBoardUrl 空——仍然诚实 not-connected）。判据：本地 `facet dashboard`（dist 壳同源）时 /tide 直接显示本机 N 张卡；platform 宿主未配置时仍显示诚实未连接 — **verify**: web 单测覆盖 `boardUrlOf` 三态（配置/同源可探/真未配置）+ 真机 ego 截图进 notes

## 4. 审核

- [ ] 4.1 审核岗按 spec 逐条核对：G1-G5 各有落点、三档判据可观测、`--json` 契约未变、无越界改动 — **verify**: `node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs`；审核结论写 `tide review-state`

## 5. 验证

- [ ] 5.1 `openspec validate tide-portable-onboarding --strict` + 受影响测试全绿 — **verify**: 退出码 0；输出含 `Change 'tide-portable-onboarding' is valid`
- [ ] 5.2 （环境门）在至少两类 harness 上真装一次（有 Bash 的 claude-code / 无 Bash 的聊天型），确认 `references/` 落地、`facet connect` 输出有下一步、第一个问题能按档位回答 — **verify**: `node scripts/check-tide-skill-sync.mjs --fix` 退出 0（整棵技能树物化到安装副本后再比对一致）
