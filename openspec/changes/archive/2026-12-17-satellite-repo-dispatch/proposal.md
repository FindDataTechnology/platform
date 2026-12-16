# satellite-repo-dispatch — 卫星仓的 change 进泵

（蓝图故事：product-blueprints/tide.yaml `us-tide-lane-any-repo`）

## Why（2026-12-17 实测复核的机制缺口）

泵（launchd `cloud.finddata.tide-dispatch` → `tide.mjs drive`）只读
`REPO/openspec/changes`（`scripts/tide-drive.mjs` 发现循环与 `planBuildableOf`、
`changeApprovalOf` 全部锚死 REPO）。引擎仓（fd-memory / fd-knowledge 等卫星仓）
自带 openspec 根，但它们的 change 对泵完全不可见——其结果：

1. 引擎类改造只能靠会话手动 `tide-run-backlog --repo <卫星仓>` 派（career 先例
   验证过通道可行，但点火靠人）。
2. 「走 tide 流程」对卫星仓不成立，与工作区规则「各仓 spec 就地治理」冲突。

## What Changes

1. 卫星仓清单：`fd-infra-deploy/tools/maintenance-roots.txt` 已是维护范围唯一真源；
   新增 `tide` 标记方式采用旁路清单 `lib/satellite-roots.js`（读同文件、取
   `satellite` 类型中带 `openspec/` 的根 + 显式白名单常数），**不改 maintenance-roots
   格式**。白名单初始：fd-memory、fd-knowledge。
2. drive 发现循环对每个卫星根跑同一套 inventory（tasks.yaml / legacy tasks.md /
   审批态 / planBuildable），产出 `{changeId, repo}` 对；同名 change 冲突时
   paas-tide 优先并具名跳过卫星仓那个。
3. lane 创建用 change 所属仓：worktree 从卫星仓开（`<repo>-drive-<slug>-wt`），
   台账 `repo` 记卫星仓，whitelist/acceptance 语义不变；`--repo` 在 spawn 参数
   里逐 change 代入（laneWorktreeFor 与 spawnLane 接受 repoBase 参数）。
4. 卫星仓不可用（路径不存在/非 git/无 openspec）→ 具名 skip 行，不崩泵。
5. **负例**：卫星仓 change 的卡绝不落在 paas-tide 台账 repo 上（同一 change 名
   在两仓并存时，两行台账 repo 各自正确）。

## 现场证据（2026-12-17 14:4x，本 change 立项当天实测）

手动 `tide-run-backlog --repo <引擎仓>` 派五条引擎 change，暴露两个缺口：

1. **泵接管会绑错仓**：台账行在 pool 状态筛选里（`ready/queued/offered/blocked`），
   泵重派时 `laneWorktreeFor`/`ensureLaneWorktree` 写死 `git -C REPO`（paas-tide）——
   引擎仓的 change 会在 paas-tide 下建树。本轮只能对引擎卡逐张 `tide cancel`
   收缩暴露面（cancel 行可被 reclaim 复活，不烧桥）。
2. **引擎仓 lane 无 node_modules**：`git worktree add` 不带依赖，判据命令
   `npm run build` 直接 ENOENT；paas-tide lane 靠手动软链，引擎仓 lane 需要
   同等待遇（本 change 2.1 的 worktree 注备步骤要包含依赖链接，或判据改用
   npx --no-install 明确失败）。
3. doubao harness 在这两个 TS/大文件仓上连续零交付（5 lane 全部短命退出），
   claude harness 重派后仍在观察——harness 选择按卡声明（tasks.yaml `harness:`）。


## 补充实测（2026-12-16 15:0x，立项当天第二轮）

4. **泵的双重接管通道**：除 pool 轮外，orphan 回收（drive 把 runner 死掉的 running
   行打回 ready）同样会把引擎行拉回可派态。手动派发的引擎 change 必须全程有
   lane 活着的守护（实践：engine-lane-guard.sh 90s 一拍，lane 死即 cancel 行），
   在卫星仓派发落地前这是唯一防线。判活不能只看 `--changes`：doubao lane 是
   `facet chat --work <worktree>` 形态，argv 里没有 change 名——按 `--work` 指向
   的 worktree 名判活才是全覆盖（第一版 guard 就栽在这）。
5. **引擎仓没有 CI 判据通道**：fd-memory/fd-knowledge 的 GitHub Actions 存在但
   tide-run-backlog 的 ci probe 走的是 platform 公开仓快照语义，引擎卡的 gate
   恒 `ci unknown`——本 change 的验收允许「ci unknown + acceptance pass」放行
   引擎卡（在 gate 面给 satellite repo 建同仓 ci probe 是后续 change）。


6. **判定面对引擎仓的坑（17:1x 实测）**：`tide-regate --merged <sha>` 写死用
   paas-tide 仓根解析祖先（`scripts/tide-regate.mjs:273`），引擎仓的交付锚在
   自己的 main 上 → `--merged fc7dac004` 直接 exit 2（"not an ancestor of HEAD
   in paas-tide"）。引擎卡的判词目前只有「派 verifier lane 在卡 runCwd 里跑」
   一条通道；--merged 收编态判词对引擎仓不可用。本 change 的 3.1 验收要覆盖
   这条：regate 的 treeRoot 从卡的 repo/runCwd 解析，不绑脚本所在仓。


7. **cleanup 类扫描件的同族假阳性（18:03 实锤）**：某个「ghost change 清理」在
   18:03:05 把 freshness 四个行全部 cancel，理由「目录/归档/lane worktree 全不
   存在」——而 change 目录在 fd-knowledge/openspec/changes/ 下、lane 树当时活着
   （一个 claude reviewer 正持 claim 在跑，18:03:28 它的 budget session 被
   budget_leak_closed 强关）。扫描件只查了 paas-tide 的 openspec 目录就判 ghost。
   本 change 落地时必须把「哪些工具假设 change 在 REPO 下」逐个清点：ghost
   cleanup、planBuildableOf、changeApprovalOf、planGaps、orphanOnly……否则引擎
   change 会被定期清扫误杀。


8. **fixture 不密封：测试调真实 pgrep（21:5x 实测）**：`scripts/test-tide-drive-satellite.mjs`
   的 first-dispatch fixture 起假 workspace，但 drive 的 in-flight guard 用真实
   `pgrep` 扫本机进程——本机恰有同名 change 的 lane 在跑时，卫星候选被判
   in-flight，测试假红（CI 无这些进程，同样的树 unit shard 全绿）。修法：drive
   的 runnerAliveForChange 注入可替换的进程探测（测试传桩），或 fixture 起随机
   change id。本卡的 acceptance 重判须等本机同名 lane 结束后再跑。

## Out of Scope

- 不做卫星仓的 CI 判据接线（fd-memory/fd-knowledge 的 GitHub Actions 判据已在
  reader 的 judge 面上按 deliverySha 对仓判定；本轮不动 reader）。
- 不改 maintenance-roots.txt 格式（旁路清单先跑通，格式合并另议）。
