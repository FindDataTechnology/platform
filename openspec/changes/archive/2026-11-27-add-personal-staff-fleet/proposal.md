## Why

用户要一支**自己的**智能体团队常驻替他处理细节事务：软件介绍、新增需求评审、潜在需求评估等。零件已有 60–70%
（团队一等公民、审计官岗位类型、委托状、永忆、文档库检索、智语房间、企微通道），但今天是散的：

- 生产上只有**一个** deputy 常务岗在跑（cell `1da519d4c1c0bf89` 的 `m_1793223622441_akv3fj`），没有幕僚长、
  没有评审官、没有侦查官，审计官岗位**从未设立**（`docs/personal-agent-status-2026-11-10.md` §九）。
- 唯一的对外团是 `product-intro-fleet`（六岗，`publicFacing=true`），它把五线话术**内联在 persona 里**——
  能复述文案，不能带素材答问题，更不能评审。
- 「知道项目最新进度」无从谈起：永忆里只有团队自己回合史，项目进度在会话记忆 / openspec / git 三处，
  没有进料口（由 `add-progress-feed` 承接）。

本 change 只做**编成**：把这五岗立起来、把分诊与隔离定死、把审计官装到位。不写进料器、不动 cheap9。

## What Changes

- **新增内部团种子** `docs/fleet-templates/personal-staff-fleet.seed.json`：五岗（幕僚长 / 评审官 / 侦查官 /
  书记 / 审计官），逐岗声明形态（会话型 / 节奏型 / 两段式）、persona 纪律与判据来源。
- **内外两个 pack 的隔离**：`publicFacing` 是 **pack manifest 级**（`lib/pack-manifest.js:1601`），不是岗位级。
  内部团 pack MUST NOT 声明 `publicFacing`；对外介绍继续用现有 intro pack。两个 pack = 两支舰队。
- **幕僚长＝单一出站**：内部团所有对外发言经幕僚长；专家岗产出只回给幕僚长，不直接对外。
- **评审/评估的产出形状落成规格**：三态结论 + 证据行 + 风险 + 工作量带；判据缺失时如实说"没有判据"，
  MUST NOT 用语气替代证据。
- **书记的诚实降级**：进度页由 `add-progress-feed` 产出；在本 change 落地时进料器尚不存在，书记
  MUST 报"进度未知（进料未接通）"，MUST NOT 凭回合记忆作答。
- **审计官装配**：复用既有 `kind:"auditor"` 岗位类型与 `auditor_submit_verdict` 工具；装配要求写明
  —「输入必须含反例集」与「无委托状不得设岗」（既有 `lib/auditor-tool-face.js` 的 `auditorAllowedFor`）。
- **跨团路由 v1 = 房间共席 + @点名**：不新增编导边（`delegate_task` 只能打本 cell 的 persona 或市场 a2a）。
- **不进公开市场**：种子入仓但不进 `STARTER_TEAMS` / 官方卡墙——它含内部判据与内部车道名。

## Non-goals

- 不写 git/openspec/handoff 的进料管线（`add-progress-feed`）。
- 不在 cheap9 上部署 runner 分片（`add-runner-on-cheap9`）。
- 不接企微/公众号（`add-staff-fleet-channels`；通道本身已在产，cell 上已有 5 个 bot）。
- 不做 `act-notify` / `act-silent`：本 change 全部岗位在 `draft` 及以下档位。
- 不新造"个人团队"实体，复用 fleet。

## Impact

- 数据：新增一个 pack（种子）与一支舰队实例；无迁移、不改表结构。
- 代码：预期零到极小——若五岗所需字段（`effort` / `contextBudget` / `cadence` / `target.kind`）已足够，
  则只有种子与测试；`design.md` D6 列了需要现场核实的三个点。
- 部署：舰队实化在既有 cell，承载沿用默认；不新增节点。
- 回滚：暂停并归档该舰队；种子留在仓里不影响任何既有团队。
