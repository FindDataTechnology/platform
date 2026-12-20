# 判据写作守则（acceptance 的 gate 真实语义）

本页是实施岗/审核岗写卡时 acceptance 判据的权威指针，来自 2026-12-15 通夜值守的
真实事故（七例假绿 + 三轮判据重写）。tide 的 gate 执行 `command` 并**只读退出码**——
你的判据就是那段命令，其它都是注释。

## 一、六条硬规则

1. **断言写进 command 本体。** note 里的文字永远不会被执行。
   - 坏：`command: node scripts/tide.mjs drive --dry-run --json`，note「必须出现 rework 行」
   - 好：`command: bash -c '... drive --dry-run --json 2>/dev/null | grep -q "mode.*rework"'`
2. **测试锚到你的新用例。** `node --test <file>` 在用例不存在时也会绿（跑的是既有测试）。
   - 好：`node --test --test-name-pattern="mixed-rank" scripts/test-tide-drive.mjs`
   - 注意：`--test-name-pattern` 无匹配时 exit 非零（0 tests 不算绿）。
3. **命令自带环境。** launcher 的 `export`（`PLATFORM_DATA_DIR`、`TIDE_SESSION_MAX_LIVE`…）
   不会被 gate 子进程或 regate 继承。判据需要的环境写进命令：
   `PLATFORM_DATA_DIR=$HOME/.facet/data TIDE_SESSION_MAX_LIVE=100 ...`
   （实测：同一命令本地带 env 绿、gate 里红——「环境输入吞判据」。）
4. **判据自造触发条件。** 不要依赖「当时运行时恰好满足」的状态。槽位满会让
   `planned` 恒空——判据自己放开槽位（`TIDE_SESSION_MAX_LIVE=100`）再断言。
5. **禁绝对路径、禁依赖仓外同级目录。** 本机绝对路径会被 `check-no-workspace-absolute`
   闸拦 push（2026-12-15 一晚咬了四次）。更隐蔽的一族：`path.resolve(SELF_DIR,
   "../../fleet-packs/...")` 这类「仓外同级目录」在本机存在、在 CI 公开快照（裁剪树）
   不存在 → 同一函数返回不同退出码（2026-12-15 tide-role 负例 exit 2≠1 实证；git
   fixture 的默认分支名 `git init -b main` 同理，CI=master）。凡测试走到这类路径，
   必须显式传参把环境变量化。
6. **交付前原文跑一遍。** 在目标 worktree 里逐条执行你自己写的 command，红绿对照；
   不得用「等价命令」代跑（路径/环境/树不同就是不同的判据）。

## 二、判据必须判对象

每条 acceptance 回答「它断言的是这个 change 的真实行为吗」：
- 域过宽：快照全域全绿才算卡绿 → 无关模块的红冻结全池（应分级）。
- 域过窄：蓝图的域注册表与能力域零交集 → 缺口扫描永远报零。
- 错树求值：在主树判 lane 交付 → acceptance 必红、重派、再红（runCwd 的真值在
  `card.source.tide.runCwd`，regale 用 `runCwdOf()`）。
- 错字段：`target` vs legacy `command`；`|` 分隔被列名拆开；CASCADE 删掉的判词。
- 时序自指：判据依赖「未来事件」（等真实事故发生）→ 用夹具演练，不用等待。
- 冻结面：判据读结算时的快照而真相在后来（用 `refreshEvidenceGate` 移动投影）。
- 环境吞：时钟敏感 fixture（cron 无 tz）、本机工具输出格式（sqlite char(31) 渲染
  平台相关）、外网可达性（「不可达」必须构造，如 `http://127.0.0.1:1`）。

## 三、负例自证（criterion-must-fire-on-real-data）

每条判据要能回答「它在真实数据上会不会触发」：阈值要有区分度（真坏必红、真好必绿）、
判据要有负例（坏输入上确实红）。绿测试不是证据——只有「在真实对象上红过」才是。

## 四、快速处置（用户 2026-12-15 授权）

判据本身写错（锚点/环境/路径）属快速修复：直接改 plan 里的 command / 台账行的
acceptance 快照（`UPDATE task_ledger SET acceptance=...`），留审计即可，不必等 lane。
行为语义变更（判据该判什么）仍走 change。

## 五、交付完整性（collector 观察，2026-12-15）

lane 交付后自查 `git status`：**untracked 的实现文件 = 交付不完整**。实测
facet-task-dashboard 1.1 的 `facet/tide-task-routes.js`（13.7K 实现）曾处于
untracked——collector 在 worker 写入之前落的提交，之后文件被留下但无提交，
卡因此 blocked 在验收面。worker 结束前 MUST 自查：白名单内每个文件
`git ls-files --error-unmatch <f>` 能命中（或已含在交付提交里）。

## 六、判据的不变量必须与调度器的写面共存（2026-12-15 实证）

ledger-repo-repoint 1.2 的判据要求「台账全局零 -wt repo 行」，但调度器**设计上**
就把 lane 的 --repo 写进台账（派发事实）——写-扫-写-扫永久对抗（实测 repoint
329→0 后一轮泵内回到 13）。写判据前先问：**这个不变量会被生产系统的哪条写路径
打破？** 会的话收窄到「真实危害面」（此例：活状态 ∧ 目录不存在 ∧ 无 runner 的
死锚点；终态行是历史事实，改写即伪造审计）。

## 七、gate 在卡的 runCwd 里执行判据命令（2026-12-15 实证）

主树里修好判据脚本、卡的 lane 树还是旧版 → gate 仍然红。修完判据/脚本后，凡
gate 面依赖它的卡，要么等 ensureLaneWorktree 拉新，要么手动刷卡的 lane 树；
对 worktree 已删的卡**不要手跑 `tide-regate <id>`**（不带 --merged 会写
unknown 事件覆盖已记录的 pass，比不动更糟——正道是 inspect 的 stalePass heal）。
