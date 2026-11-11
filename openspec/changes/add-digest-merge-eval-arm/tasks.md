## 1. 场景集扩出 shared 分区

- [ ] 1.1 `ContinueScene` 增 `history.sharedPages` / `history.sharedNotes`，并在 `validateScenes` 里校验：至少一个场景三类前史分布达标（两分区 / 只 own / 只 shared）。verify：`npm test` 覆盖 `validateScenes` 的用例对三类场景各一条，缺 shared 分区的旧场景仍通过
- [ ] 1.2 `loadScene` 把 shared 分区材料种到同一 root 的 `shared` 项目下（生产形状：`d/<fleetId>/shared`）。verify：单测断言同一 scratch root 下 `distinctProjects()` 含 `agentEval` 与 `shared` 两者
- [ ] 1.3 场景集补三类场景，`expected_background` 每条标注所属分区。verify：`node -e` 统计三类场景各 ≥3 条，且每条期望背景都带分区标记

## 2. 两个对照臂

- [ ] 2.1 抽出 `digestBlock(root, project, scene, { projects, budget })`：支持一次请求读多分区（走 `hybridCandidates` 的 `projects` 入参，与生产同一检索实现）、支持指定预算。verify：单测对同一夹具分别产出单分区块与两分区块，两分区块逐条带来源标注
- [ ] 2.2 新增 `digest-merged`（`projects=[own,shared]`，budget=`segBudget*2`）与 `digest-split`（两次单分区读，各 `segBudget`，块按 own→shared 拼接）两臂。verify：单测断言两臂注入口的**总预算相等**，且 token 估计差 ≤5%
- [ ] 2.3 盲评映射扩到 5 臂，但三臂门只喂原本的三臂。verify：单测断言三臂门的输入记录里不含任何 `digest-*` 臂；盲评标签对 judge 不可见

## 3. 判定与入档

- [ ] 3.1 实现 `computeMergeVerdict(perScene)`：主判据「胜+平 ≥ 0.70」、辅判据「两指标平均分差 ≥ −0.25」，两者同败=回归、单败=存疑。verify：单测用合成数据构造通过与回归两种情形
- [ ] 3.2 运行记录落「两态对照」独立条目：场景集版本、代码版本、逐场景两臂分数、token 消耗、平局占比。verify：跑一次后读 run 记录，四类字段齐全且与三臂门记录分列
- [ ] 3.3 阈值来源可核：记录里引用本 change design D4 的阈值，不在代码里另写一份。verify：改 design 的阈值文本后，测试断言代码读到的阈值未变（阈值以代码常量为准、design 引用它，二者不一致即红）

## 4. 跑一轮并落结论

- [ ] 4.1 `--only` 取 ≥12 场景跑通两臂，记录 token 成本。verify：run 记录存在，n≥12，两臂各 n 条评分
- [ ] 4.2 出裁决并回填本 change。verify：裁决为通过/存疑/回归之一，且写明平局占比与两臂分差
- [ ] 4.3 若判回归：删 `FD_MEMORY_DIGEST_MERGE_OWN_SHARED` 并重建 platform，记录停机窗与恢复形状。verify：`tools/yongyi-digest-turn-cost.mjs` 显示请求/回合回到 ~3
