# acp-tool-permission-policy delta

## ADDED Requirements

### Requirement: 写面污染按轮内净值判定

collector SHALL 在每张 `role=reviewer` / `role=verifier` 卡紧贴 `dispatchTask` 之前取一次 worktree 快照（脏文件 + HEAD），回合 settle 后复读同一 worktree，按轮内净值判污染：`polluted = dirty(轮结束) − dirty(轮开始) − openspec/changes/<change>/notes/ − 残渣白名单`。判定 SHALL 由纯函数 `judgeWriteFacePollution` 产出 `{ status, ok, reason, reasonCode, evidence }`，`status` 只取四值：`pass` / `fail` / `unknown` / `not_applicable`。

#### Scenario: 审核轮用 Bash 写了实现文件被事后作废（F19 形态）

- **WHEN** 一个 `role=tide-reviewer` 的卡在轮内经 Bash 重定向或 `python -c` 写下 `notes/` 之外的 `compat_entry.py` 及其测试，回合结束探针复读 worktree
- **THEN** 这些文件出现在轮内增量里，该轮 verdict 作废，越界文件被逐个点名，该轮交付不进任何提交

#### Scenario: 只读加 notes 的正常审核不误伤

- **WHEN** 一张 `role=tide-reviewer` 卡整轮只读代码、只写 `openspec/changes/<change>/notes/reviewer-*.md`
- **THEN** 轮内增量扣除 notes/ 与残渣白名单后为空，verdict 保持原判，不新增回合、不新增 transition

### Requirement: 判不了与判过不共用返回形

`pollutedFiles=null` SHALL 表示快照读不到，MUST NOT 与空数组（读了，没有脏文件）混同。`ok` 只在 `pass` / `fail` 上是布尔，`unknown` 不是 `false`——判不了不拦，也不判过；调用方 MUST NOT 把 `unknown` 当 `pass` 用。

#### Scenario: 判不了与判过在出参上可分

- **WHEN** 同一张合法 change id 的卡，一幅快照读不到（`pollutedFiles=null`、`headMoved=false`）与一次读到零脏文件（`pollutedFiles=[]`、`headMoved=false`）分别送进同一个纯判定
- **THEN** 前者得 `status=unknown`、`ok=null`，后者得 `status=pass`、`ok=true`，两者不共用同一个返回形

### Requirement: 残渣白名单按语义扣不按文件名放行

残渣白名单 SHALL 写死在一个导出常量里，语义固定：`node_modules/`、`coverage/`、`.nyc_output/` 按**任一层**目录名命中（monorepo 的 `packages/x/node_modules/` 同样是安装残渣）；`.facet*` 只认**仓根**第一段（`src/.facet-helper.js` 这类深层同名文件不豁免）；`*.log`、`.DS_Store` 按 basename 命中。`evidence.files` 只列违反判据的文件，被扣掉的 notes 与残渣分别列在 `evidence.notes` / `evidence.residue`，供人一眼分辨误判。

#### Scenario: 残渣白名单按语义扣、不按文件名放行

- **WHEN** 轮内增量含 `packages/x/node_modules/.bin/y`、仓根 `.facet-acp-sessions.json` 与 `debug.log`，同时含 `src/.facet-helper.js`
- **THEN** 前三者被扣成残渣（列进 `evidence.residue`），`src/.facet-helper.js` 仍算越界改动（列进 `evidence.files`），该轮判污染并只点名它

### Requirement: 轮内 HEAD 移动即判污染

轮开始 HEAD ≠ 轮结束 HEAD SHALL 先判 `fail`，与该轮文件列表读不读得到无关（review/verify 在自己回合 commit 的形态）。判为污染时，该轮 verdict SHALL 作废、SHALL 点名越界文件、该卡 MUST NOT 以 pass 进台账、该轮交付 MUST NOT 进任何提交。

#### Scenario: 轮内自己 commit 也算污染

- **WHEN** 一张 `role=tide-verifier` 卡在轮内把自己改的文件 `git commit` 掉
- **THEN** 轮开始 HEAD ≠ 轮结束 HEAD，判污染，与留脏文件走同一条作废路径

### Requirement: 判不了的三种情形判 unknown 不判过

判 `unknown`（不判不拦，卡留 ready 并打日志）的情形至少三种：本轮开始/结束快照读不到（`task.repo` 无 worktree、git 不可用）；卡上没有可识别的 change id（扣不掉 `openspec/changes/<change>/notes/` 前缀）；脏文件已扣净但 HEAD 前后读不到。任一情形 MUST NOT 记为 pass。`TIDE_WRITE_FACE_PROBE` 取 `off|0|false|no` SHALL 一键关闸（默认 on），回滚不动已落台账数据。

#### Scenario: 读不到 git 判 unknown 不判过

- **WHEN** 探针在 `task.repo` 读不到 worktree，或 git 不可用
- **THEN** 判 `unknown`，卡留 ready 并打日志，MUST NOT 写成 pass

#### Scenario: 一键关闸

- **WHEN** 以 `TIDE_WRITE_FACE_PROBE=off` 启动收集器
- **THEN** 写面探针不产生新的作废或事件，既有台账数据不变

### Requirement: 只判 reviewer 与 verifier 两岗

台账 role 带 `tide-` 前缀（`tide-reviewer` / `tide-verifier`），`review` / `verify` 是同一岗位的另一种拼写，四者 SHALL 都被识别；识别不了的 role SHALL 判 `not_applicable`——MUST NOT 误判成污染，也 MUST NOT 静默落成 `pass`。merge 占位卡（`kind=review` 但 `role=tide-steward`）MUST NOT 被这把尺子打。

#### Scenario: 合并占位卡与识别不了的 role 不被误判

- **WHEN** 一张 `kind=review` 但 `role=tide-steward` 的 merge 占位卡跑完回合并留下 merge/push 写面，或一张 job 的 role 拼写不在 `reviewer` / `verifier` 及已知别名内
- **THEN** 判定为 `not_applicable`，不产污染、不改判，其写面不受影响

### Requirement: 写面污染落成可复核的台账事实

三件事 SHALL 在同一事务里完成（缺一条，改判就落不了地）：事件名 `task.review_polluted`，detail 带 `role`、越界 `files`、HEAD 前后快照与原样探针；新 reason 码 `review_face_polluted`；卡 transition 照既有拒绝写面走 `ready → blocked → failed`，只动 `ready`（`done` 是既成事实，`blocked` 已被拒过，`queued` / `offered` 还没跑）；并追加一条比先落 pass 更晚的 block 审核行（`reviewer=tide-write-face-probe`、`verdict=block`、reasons 带文件名），使 admit 的「同 taskId 最新一条赢」读出 block。

#### Scenario: 台账能查到事件与两次 transition

- **WHEN** 一张审核卡因写面污染作废后执行 `tide show <taskId>`
- **THEN** 输出含 `task.review_polluted` 事件（detail 有 role 与文件名）与 `ready → blocked → failed` 两条 transition

#### Scenario: 先落的 pass 被更晚的 block 行压过

- **WHEN** 同一 taskId 先有一条 pass 审核行，随后写面探针追加一条更晚的 block 行
- **THEN** `tide admit --change <id>` 拒绝，reasons 带被点名文件，不把污染轮的 pass 当结论

### Requirement: 改判只认 fail 且探针先于交付提交

改判写面 SHALL 只接受 `probe.status=fail`：`pass` 不该改判，`unknown` 是「判不了」而不是「判过」，此二者 MUST NOT 触发改判。探针 SHALL 跑在 `commitDelivery` 之前：fail 就不提交该轮、不写 pass。控制台 SHALL 一行点名（taskId / role / 文件数 / 前几个文件名 / `failed(review_face_polluted)`），其余三态 MUST NOT 产同一行。复跑 SHALL 用既有动词 `node scripts/tide-regate.mjs <taskId> --role reviewer`，MUST NOT 新增 tide 动词造第二套结论面。

#### Scenario: 判不了的探针不触发改判

- **WHEN** 有人拿 `status=unknown` 或 `status=pass` 的探针结果去调改判写面
- **THEN** 写面拒绝（只认 `fail`），台账不新增事件、不新增 transition，卡保持原状态

#### Scenario: 干净轮不产污染行

- **WHEN** 一张审核卡整轮干净（`status=pass` 或 `not_applicable`）
- **THEN** 控制台不产写面污染那行，日志里「判过」与「判不了」不长得一样

#### Scenario: 复跑不改判定口径

- **WHEN** 对同一 taskId 执行 `node scripts/tide-regate.mjs <taskId> --role reviewer`
- **THEN** 复跑读到同一 worktree 与同一探针结论，不引入第二套判定入口

### Requirement: 命令前缀 deny 只作卫生不作写面边界

`review` / `verify` 档位的 deny MAY 追加 `Bash(git commit *)`、`Bash(tee *)`；这是「少一次手滑」的卫生，MUST NOT 被表述为或当作写面边界。理由 SHALL 写进规则旁注释与相关文档：Claude Code 的 Bash 权限规则是前缀匹配，`echo x > f`、`cat > f`、`sh -c`、`node -e`、heredoc 均不在可枚举前缀内；且 dsh 车道对 `resources.toolFace` 没有消费点，连物化都不发生。写面判据 SHALL 只由轮后 worktree 探针判，使 dsh / claude / doubao 三车道同一把尺子。

#### Scenario: 档位 deny 追加不改变判据

- **WHEN** `review` 档位 deny 追加 `Bash(git commit *)` 与 `Bash(tee *)` 后，一张审核卡用 `echo x > src/app.js` 写了源码
- **THEN** 前端 deny 拦不住这类写法不记为缺陷，轮后探针仍把该轮判污染并作废

#### Scenario: 换 harness 判据不依赖 toolFace

- **WHEN** 同一张审核卡改在 dsh 车道运行（`toolFace` 未被物化）
- **THEN** 写面探针照常读 worktree 并作废污染轮，判据与 claude 车道一致
