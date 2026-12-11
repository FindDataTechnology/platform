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

- [x] 3.3 **[2026-12-11 口径修正：优先服务端层，避开 8GB 禁 web build]** `facet/index.js` 侧新增 facet 自己的只读 `/api/config`（返回 `{ tideBoardUrl: <本服务自报 base> }`——同源可探），挂在 registerTideOverviewRoutes 旁；旧 SPA 的 boardUrlOf 原样消费该字段即得同源 URL，零 web 源码改动。web 源码层（boardUrlOf 三态）作为后续打磨可选项。判据：本地 facet dashboard 启动后 `curl localhost:<port>/api/config` 返回 **JSON** 且含非空 tideBoardUrl（等于自身 base）、**不得 5xx/非 JSON**（app-config-store 消费失败会整站降级）；首页与 /tide 均正常渲染；本机验收必须见表格行数>0（诚实空态仅适用干净机器）。原（web 层）判据：`web/src/pages/TideBoardPage.tsx` 的 `boardUrlOf`：config.tideBoardUrl 为空时退到**同源相对路径**（facet 自己就提供 /api/tide/tasks——本地 `facet dashboard` 场景零配置可看台账）。两种「未连接」必须分开：①同源可探（facet 自己服 SPA 时 default 相对路径，直接 fetch）；②真未配置（platform 宿主而 tideBoardUrl 空——仍然诚实 not-connected）。判据：本地 `facet dashboard`（dist 壳同源）时 /tide 直接显示本机 N 张卡；platform 宿主未配置时仍显示诚实未连接 — **verify**: web 单测覆盖 `boardUrlOf` 三态（配置/同源可探/真未配置）+ 真机 ego 截图进 notes

## 3.4 本地 pack 读面（us-local-pack-dashboards 承接，2026-12-12 提案补卡）

- [ ] 3.4 `facet/index.js` 增 GET `/api/mypacks` 本地只读清单：已装 pack（`installed_packs`）∪ 本地 packs 目录，只读；POST/DELETE 仍 501 — **verify**: `facet/index.js` 含 `/api/mypacks`（实施前该串已被 `:231` 的认证段占位，真实装时应改判 GET 处理器本体）；`node --test facet/tide-overview-routes.test.mjs`
- [ ] 3.5 （审核）实例 pack 带 `dashboard` 段的真装验收：真装后 `GET /api/mypacks` 列出该 pack、看板 200 + CSP sandbox；未声明 dashboard 段不出空入口；写操作仍 501 — **verify**: `node --test facet/pack-dashboard-routes.test.mjs`（服务侧 14 tests；安装侧按 3.4 的真端点核对）

## 4. 审核

- [x] 4.1 审核岗按 spec 逐条核对：G1-G5 各有落点、三档判据可观测、`--json` 契约未变、无越界改动 — **verify**: `node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs`；审核结论写 `tide review-state`
  - 证据（2026-12-11 实施岗代审·第 2 轮）：`node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs` → **18 tests / 18 pass / 0 fail，exit 0**（5 + 13）。
  - 本轮按白名单修补 4 处「文档教了实现没有的东西」（改完复跑上述 18 条仍全绿）：① `tide-dispatch/SKILL.md:38` 把 `--facet-harness` 说成运行线 → 改「兼容位、驱动不读取；运行线用 `--runner facet|acp`」（依据：`scripts/tide-run-backlog.mjs:23,33` 只有注释提及，全仓无读取点）；② `manifest.json` 的 `tide-merge` 描述仍写「合并 worker 分支」→ 对齐 SKILL frontmatter 的「派给主理人（--role steward）回合」（协调者禁止自行 merge，`tide-merge/SKILL.md:38`）；③ `README.md:36,46` 写 `facet install` 只落 `SKILL.md` → 整棵树（1.6.0 起 connect/install 落 `references/**`）；④ `README.md:105` 补「未配置时内建 `dsh`；`--facet-harness` 不读取」。
  - **阻断项（不属 4.1 五条判据，但阻断 5.1 与合并）**：`scripts/tide.test.mjs:442-445` 仍钉 manifest `1.5.0` + 五个技能；1.1 升到 1.6.0/六技能后该测试红（25 tests / 24 pass / 1 fail；CI shim `scripts/test-tide.mjs` 同红 exit 1）。该文件不在本 change 任何卡的 `files[]` 里，交调度岗补卡（详见 5.1）。
  - G1：`tide-onboard/SKILL.md:14-20` 入口三级；五份技能 `SKILL.md:12` 第 0 步指路 `tide-onboard`。G2：`manifest.json:16-18,45-47` 注册 + `facet/cli/facet.js:3089-3093` connect 下一步 + `:5438-5439` doctor 行。G3：`tide-onboard/SKILL.md:38-40`（`--dry-run` / `--harness dsh` / `--pack` / `--no-role`；读取点实存 `scripts/tide-run-backlog.mjs:156,121,150,149`）。G4：`tide-onboard/SKILL.md:29-36` 三档表（判据/能/不能 + 不得空答案）；机器面 `guides-alignment.test.mjs:197-207`。G5：`facet/cli/facet.js:1934-1958` `copySkillAux` + `:1987-1995` 整树落盘 + `scripts/build-facet-cli.mjs:329-332` `cpSync` 整目录。
  - 三档判据可观测：命令档=第 1 步命中且 status 给真账/诚实空态（`tide-onboard:32`）；工具档=MCP 查安装与市场、台账由用户贴回（`:33`）；对话档=可复制清单+能力边界（`:34`）；三档共同禁止空答案与假执行（`:36`）。
  - `--json` 契约未变：`facet/cli/facet.js:241` 的 install `--json` 字段集未改；`installFirstPartyGuides` 仅被 `connectRun:3071` 调用（connect 无 `--json`，`facet.js:411-415`）；doctor 新行 `ok=null` 为咨询态、不进退出码（`facet.js:5493-5503`）。
  - 无越界改动：本 change 5 个提交 `fc27bc532 / 1afb3ffc5 / 14cbced56 / a55fed025 / e83f9578f` 的改动文件 ⊆ proposal「Impact」清单 + 本 `tasks.md`。
  - 非阻断发现（如实列出，本轮不修补——两处都不在本卡文件白名单）：① `facet/cli/facet.js:1904` doctor 咨询行的「想直接敲 tide：npm i -g @finddatatechnology/facet」只装出 `facet`（`facet/cli/package.json:6-7` 的 bin 仅 `facet`），裸 `tide` 命令来自独立包 `@finddatatechnology/facet-tide`（`openspec/specs/facet-tide-distribution/spec.md:10`），建议下一轮改指向后者。② `scripts/check-tide-skill-sync.mjs:267-268` 的漂移提示仍说「`facet connect` … 只写 SKILL.md」，1.6.0 起 connect 已落整棵树（`facet/cli/facet.js:1987-1995`），说明文字过时；且该行如实打印了 `facet install tide-guide` 字样，按 spec「MUST NOT 输出」字面有歧义（意图是修复命令不指向它）。

## 5. 验证

- [x] 5.1 `openspec validate tide-portable-onboarding --strict` + 受影响测试全绿 — **verify**: 退出码 0
  - **2026-12-12 实测**：`openspec validate tide-portable-onboarding --strict` → `Change 'tide-portable-onboarding' is valid`（exit 0）；`node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs facet/tide-overview-routes.test.mjs` → 22 tests / 22 pass / 0 fail。；输出含 `Change 'tide-portable-onboarding' is valid`
  - 证据（2026-12-11 第 2 轮）：`openspec validate tide-portable-onboarding --strict` → `Change 'tide-portable-onboarding' is valid`，exit 0 ✅。
  - 本 change 点名的两份测试：`node --test facet/cli/facet-onboarding.test.mjs facet/cli/guides-alignment.test.mjs` → 18 pass / 0 fail，exit 0 ✅（5 + 13）。
  - **BLOCKED(cross-cluster)：受影响测试 `scripts/tide.test.mjs` 红**——`node --test scripts/tide.test.mjs` → 25 tests / 24 pass / **1 fail**（`scripts/tide.test.mjs:444`：`'1.6.0' !== '1.5.0'`；`:445` 的 `onDisk` 仍列五个技能，缺 `tide-onboard`）。CI 车道 `node --test scripts/test-tide.mjs`（scripts 单元 lane 的 shim）同样 24/25、exit 1。该文件不在本 change 任何卡的 `files[]` 里。**解除条件**：调度岗补一张拥有 `scripts/tide.test.mjs` 的卡，把版本断言改 1.6.0、`onDisk` 补 `tide-onboard`、测试标题「five」→「six」；修后该文件全绿再勾 5.1。
- [ ] 5.2 （环境门）在至少两类 harness 上真装一次（有 Bash 的 claude-code / 无 Bash 的聊天型），确认 `references/` 落地、`facet connect` 输出有下一步、第一个问题能按档位回答 — **verify**: `node scripts/check-tide-skill-sync.mjs --fix` 退出 0（整棵技能树物化到安装副本后再比对一致）
  - **BLOCKED(needs-environment)**：本机跑不出「至少两类真实 harness 真装 + 安装副本存在」的代表性结果；未勾、未伪造。

## 6. 提案补卡（2026-12-12：acceptance.yaml + 3.4/3.5 定义）

- [x] 6.1 新建 `openspec/changes/tide-portable-onboarding/acceptance.yaml`：按 `facet-plugin-host/acceptance.yaml` 的 scenarios 格式（story/scenario/kind/target/expect）声明 `us-local-first-board` 的 `ac-lfb-1`/`ac-lfb-2`，判据物 `node --test facet/tide-overview-routes.test.mjs`（实测 4 pass / exit 0）；`ac-lpd-1..4` 诚实留缺（读面实现未存在，不拿相近测试冒充） — **verify**: `readAcceptanceDecl` → `ok: true, 2 scenarios`（点号 id `us-local-first-board.ac-lfb-1/2`）；`validateAcceptanceDecl` → `ok: true`；负例 `ac-lfb-3` → `ACCEPTANCE_SCENARIO_UNKNOWN（有：ac-lfb-1, ac-lfb-2）`
  - 覆盖边界（报回调度岗）：该测试判 `tideConfigPayload`（同源 base 可得，3.3 的 ENABLER），不渲染 /tide、不断言行数>0 与诚实空态；要宣称 ac-lfb 的 THEN 需补渲染面判据（未伪造）。
- [x] 6.2 `tasks.yaml` 末尾追加两张实施卡：3.4（`facet/index.js` 的 GET `/api/mypacks` 本地只读清单 = `installed_packs` ∪ 本地 packs 目录，POST/DELETE 仍 501）与 3.5（实例 pack 带 `dashboard` 段的真装验收，review，判据物 `facet/pack-dashboard-routes.test.mjs`，14 pass），`tasks.md` 同步 — **verify**: 6.2 的 `cards-writable` 正则 → exit 0；`loadTaskPlanFile` → 14 tasks 全部通过字段/依赖校验；`tide-run-backlog --changes tide-portable-onboarding --limit 0 --db /tmp/probe-tpo2.sqlite --fleet probe` → `tasks.yaml 14 张卡 — 10 implement / 2 review / 2 verify`，分卡列表含 3.4/3.5
  - 环境注记：本机默认 node v20.20.2 载入 `better-sqlite3` 段错误（SIGSEGV），probe 改用 `/opt/homebrew/opt/node@22/bin/node` 跑通解析；脚本随后以 rc=3 停在 `REPO_IN_FLIGHT`（本树有未提交改动 + 4 分钟前提交）——是仓库状态守卫，不是解析失败。
  - 已知弱判据（报回调度岗，约束①）：3.4 的 `file-contains "/api/mypacks"` 在实施前已被 `facet/index.js:231` 的 `app.all("/api/mypacks", rejectUnauthenticatedSoft)` 满足，单独不具判别力；真实装时应改判 GET 处理器本体或补真路由测试。
