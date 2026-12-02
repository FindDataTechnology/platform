# Tasks

## 1. 探针骨架

- [x] 1.1 选落点并建脚本（优先 `scripts/journey-yizuo.mjs`，复用 ego-browser；不新建框架）。验证：脚本能启动浏览器、打开 prod 入口、断言当前登录邮箱来自活会话。→ 实跑 prod：identity actual=`aloadtree@gmail.com`，exit 0，截图证据 `evidence/step-0-entry.png`。
- [x] 1.2 统一报告写入器：每步产出 `{step, actions, waitMs, errors[], needsExplanation, blocker, evidencePath}`，同时写 JSON 与 Markdown 摘要；证据目录与报告同次运行。验证：用一次空跑（只有第 0 步）断言两种产物都存在且 JSON 可解析。→ `scripts/test-journey-yizuo.mjs` 5/5 绿；实跑产出 `report.json` + `report.md` + `evidence/`。
- [x] 1.3 身份守卫：把「断言登录邮箱」做成前置步骤，不匹配 `aloadtree@gmail.com`（或环境变量指定账号）即拒绝运行并退出非零。验证：故意指定错误账号，断言探针不进入旅程。→ `JOURNEY_EGO_EMAIL=not-the-owner@example.com` 实跑 exit 2，`firstBlocker=email-mismatch`。

## 2. 四步旅程

- [x] 2.1 步骤一「装 pack」：从市场/目录安装一个可删除的测试 pack，断言装后入口可见。验证：成功后入口出现；失败时记录首个断点并停止。→ 脚本实跑 2026-12-02：装「数据流管家」v5，`我的` 已安装列表可见，4 个操作 / 39.4s，无断点（`runs/2026-12-02T06-55-10-029Z/evidence/step-1-install-pack.png`）。
- [x] 2.2 步骤二「首轮对话」：发一句真实问题，断言拿到回答正文（不是「已发送」）。验证：报告里该步 `waitMs` 为到回答正文的真实耗时；无回答即断点。→ 同次实跑：发出带唯一标记的问题，`turn-assistant` 正文出现，`waitMs=36461ms`，答案正文存 `evidence/step-2-first-conversation-answer.txt`，无断点。**2026-12-02 修复复跑不独立**：每轮先等 runtime ready、点侧栏「新建」并连续三次轮询断言空白（无 `turn-user`/`turn-assistant`）再发送，否则记 `session-not-blank`；同一空白会话里走「与谁对话 → 点刚装 pack 角色」并界住断言触发器文案切到该角色（未列出记 `pack-role-not-listed`，点了不生效记 `role-selection-ineffective`）。见 `runs/run1-2026-12-02T07-55-13Z`、`run2-2026-12-02T07-57-01Z`。
- [x] 2.3 步骤三「存为方案」：用会话菜单「存为我的方案」保存，断言方案出现在「我的」列表。验证：列表可见该方案名；失败即断点。→ 全链路实跑 `runs/2026-12-02T08-07-33-019Z`：复用 2.2 新建的会话，菜单保存成功，「与谁对话」的「我的」列表滚到可见该方案名（`evidence/step-3-mine.png`、`step-3-save-as-plan.json` presetId=user.mx5ufy08；回合生成中写 preset 会 409，步骤先等会话空闲）。
- [x] 2.4 步骤四「复用/分享」：从方案重新开始一次对话或产生可分享入口，断言复用成功。验证：记录实际可观测到的最强判据（复用成功或分享入口已生成）；跨身份可打开列为非目标。→ 同次全链路实跑两条判据都拿到：新会话选择器切到该方案（`evidence/step-4-reuse.png`，reuse=true，服务端 agent_changed 后 label 才变）且会话分享链接已生成（`evidence/step-4-share.png`，`/api/share` 有该会话 token，share=true）。刚存的方案可能不在运行时 roster 首批，步骤含一次刷新重试以覆盖该时序。
- [x] 2.5 人工解释标记：每个断点必须回答「用户不看文档能否继续」；无法自动判定时由执行者在报告中显式置 `needsExplanation`。验证：报告中每个断点都有该字段且非空。→ `makeStep()` 在无阻断者/空白 `needsExplanation` 时抛 `JourneyExplanationError`（`JOURNEY_EXPLANATION_MISSING`），`buildReport()` 经此归一化，报告无法写入未解释断点；`scripts/test-journey-yizuo.mjs` 9/9 绿（新增 2 例覆盖拒绝与报告全断点非空）。

## 3. 基线与候选切口

- [x] 3.1 用真身份在生产跑一次完整旅程，产出基线报告（截图 + 每步数字）。验证：报告落 `openspec/changes/yizuo-user-journey/` 下的证据目录，四步或首个断点齐全。→ `baseline-2026-12-02.md` + `evidence/*.png`（ego 手工驱动，2026-12-02）。
- [x] 3.2 按 `首个断点 > 人工解释 > 操作数 > 等待` 排序，写前 3 个候选切口，每个标注可复用的既有设计（`chat-kit` / `PageShell` / `StatesKit` / `conversation-contract`）。验证：3 个候选都能在报告里指到具体步骤与证据。→ 见 baseline 报告末节。
- [x] 3.3 复跑一次确认断点稳定（同断点连续两次才升级为候选）。验证：第二次运行报告与第一次对比，断点位置一致或差异有解释。现状（2026-12-02，gitee/main `123b73c98`）：脚本化复跑 3 次（`runs/2026-12-02T07-33-38-634Z`、`07-35-12-100Z`、`07-37-11-306Z`），见 `runs/stability-2026-12-02.md`。两次干净运行首个结果不一致：run 1 无断点，run 3 `no-answer-body`（180s 无正文）；run 2 `pack-install-error` 为 run 1 装包把 cell MCP 推到上限 30 的账号状态副作用。**断点不稳定，未达成，保持未勾选**。另：2.3/2.4 未在 main，候选切口 #1（角色选择不生效）未被脚本覆盖，需先让 2.2 每轮新建空白会话、补 2.3/2.4 及角色选择路径后再复跑。差异解释见该报告。**→ 2026-12-02 修复后复跑达标**：三个根因（每轮新建空白会话并断言为空、角色选择进脚本并界住断言、零 MCP 测试包 + 跑完还原）修好后连续两次干净运行（`runs/run1-2026-12-02T07-55-13Z`、`runs/run2-2026-12-02T07-57-01Z`）均为无断点，步骤序列/操作数/首个断点一致，角色均切到「走查小助手」并拿到正文；账号已还原（测试包卸载 200，安装数仍 63）。详见 `runs/stability-2026-12-02-task33.md`。候选 #1 在空白会话不触发，其真实条件（已开始会话头静默失败）已由基线记录为独立产品切口。

## Workflow follow-up

- 候选切口各自立小 change，本变更不改产品行为；全部跑完后再评估是否归档。
