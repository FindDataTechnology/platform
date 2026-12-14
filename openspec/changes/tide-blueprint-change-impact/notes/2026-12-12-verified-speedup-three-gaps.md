# verified 提速三缺口（用户 12-12 点题，b7 数据，协调岗事实输入）

## 用户定性

「某个岗位交给他，他就会配合子智能体迅速地看蓝图下系统的缺陷」——规划岗（planner）
必须成为一等岗位；verified 进度慢是机制问题不是执行问题。

## 数据（b7 实测 16:35）

- career 23 故事仅 3 条挂 change（全来自 career-wave1），**20 条零 change**——瓶颈在
  「故事→change」转化岗缺失，不在 tide 执行。
- 近 4h：doubao 97 会话（顶 30/h 上限），**claude 0 会话**——8 槽位+每小时不限量
  完全闲置（协调岗已修：池填充器加 claude 溢出路由，doubao≥28/h 时自动分流；
  steward 合并轮保持 doubao——claude/fable 在该形状今天两次零产出实证）。
- 周期：cw1 3.1h / entry-wire 0.9h / xrs 6.4h；返工轮一半是判据形状缺陷（F27/28/33/34 已修族）。

## 缺口 1：规划岗（planner）一等岗位

- 职责：读蓝图 YAML + 系统现状（tide status/board/仓库 grep/CI）→ 输出缺口报告 +
  change skeletons（proposal/design/tasks.yaml/acceptance.yaml 骨架）。
- 落点：tide-blueprint-change-impact 已立（提案里 ③ 就是规划岗角色定义），其 1.1 卡
  role=tide-proposer **可直接派**——调度链已支持卡级 role（agentForTask 读卡声明，
  tide-proposer 在 pack manifest 里存在）。缺的只是把它派出去并验收。
- 判据：planner 回合产物 = 新 change 目录（含完整 skeleton）+ 报告事件；负例：
  只出报告不出 skeleton 不算交付。

## 缺口 2：双 harness 并行（**已由协调岗修复**）

池填充器已加路由：doubao 小时窗 ≥28 时溢出 claude（perHarness live<6 时）。claude
模型 fable 经 harness.json 已配。真跑验证：`--harness claude --dry-run` 解析出
`harness=claude model=fable`。同 change 不双 harness 并发（pgrep 守卫按 argv 前缀）。

## 缺口 3：evidence-backfill 薄卡波

yizuo 3/4、facet-core 有产物的故事：一批「只补 acceptance.yaml 声明 + 跑 regate」
的薄卡（无代码实施）。几天内把 verified 5→15+，同时真验 F27/F28/F33 证据链。
走 tide 卡立，不手改蓝图。
