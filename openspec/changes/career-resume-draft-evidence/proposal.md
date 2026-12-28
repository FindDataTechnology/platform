---
stories:
  - us-a-resume-draft
---

# career 故事证据：agent 按 JD 草拟简历（只用已确认素材）

## Stories

- us-a-resume-draft

## Why

career 蓝图里 `us-a-resume-draft` 已是 ready，但没有挂任何载体 change，两条 Given/When/Then 场景也没有被 `acceptance.yaml` 声明——蓝图无法把它判成 verified，story gap 扫描持续把它当无载体故事。

本仓此前只有 `us-h-seeker-narrate-experience`（求职者口述真实经历落素材库）的蓝图文案与 `jobseeker-presets` 里的 `resume-writer` 技能说明（给副驾看的纪律文字），没有可执行的「按目标 JD 与已确认素材生成可追溯简历」能力。本 change 把「副驾执行读目标 JD 与已确认素材 → 按 JD 关键词重排 → 生成每段挂素材 id 的 markdown → 对不上的 JD 关键词列待补充清单」落成可跑的内核 + CLI + 场景探针：

- `lib/resume-draft.js`（纯函数，零 IO）：
  - `normalizeMaterials` 只放行已确认（`confirmed:true` 或 `status:"confirmed"`）且未删除的素材，未确认/已删除的只在 `excluded` 里记 id（不泄露内容）；
  - `extractJdKeywords` 从 JD 抽关键词（显式 `keywords` 优先；否则英文技术词（去停用词）+ 中文能力/领域词表按首次出现顺序，含同义词归一 Node.js/PostgreSQL/K8s 等）；
  - `buildResumeDraft` 逐词与已确认素材匹配 → 素材条目与要点按命中数降序重排（同分保持原序，只重排原文不改写）→ 生成 markdown：每条正文段末尾标 `[素材:<id>]`（JD 来源标 `[JD]`）、末尾「出处索引」映回 `source` 原话；对不上的 JD 关键词只列进「待补充清单」，正文不出现（不编造）。
- `scripts/resume-draft.mjs`（CLI）：`draft --materials <file> --jd <file> --out-dir <dir> [--name <slug>] [--role <岗位>] [--now <iso>] [--json]`；默认输出目录 `JOBSEEKER_RESUME_DIR` 或 `~/job`，文件名 `resume-<slug>.md`，若已存在依次写 `resume-<slug>-v2.md`、`-v3.md`…（`flag:"wx"` 原子占位，绝不覆盖旧版）。
- `lib/resume-draft.test.mjs`：7 条单测（内核 + CLI 端到端 + 错误面）。
- `scripts/test-career-stories.mjs`：新增 `us-a-resume-draft.acc-a-resume-1` / `acc-a-resume-2` 两条真跑 CLI 的场景判据（临时目录、不联网、不写用户目录）。

缺的是 change 侧的场景声明与蓝图侧 `links.changes` 双侧登记。本包基于当前基线落地，不依赖并行工作包的未合并改动，也不改动 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 等宿主路由文件。

## What Changes

1. `acceptance.yaml`：2 条 dotted 场景声明（`us-a-resume-draft.acc-a-resume-1` / `acc-a-resume-2`），target 指向 `node scripts/test-career-stories.mjs --story us-a-resume-draft --scenario <id>`。
2. `specs/career-resume-draft-evidence/spec.md`：本 change 的能力增量（两条场景可判 + 声明与蓝图双侧登记）。
3. `lib/resume-draft.js`、`scripts/resume-draft.mjs`、`lib/resume-draft.test.mjs`：简历草稿内核、CLI 与单测。
4. `scripts/test-career-stories.mjs`：两条场景判据（真跑 CLI，临时目录）。
5. 蓝图 `product-blueprints/career.yaml` 的 ready 故事 `us-a-resume-draft` 双侧登记（`links.changes` 挂本 change，版本 14→15；status 保持 ready，不手改 verified）。

## 判据口径

- `acc-a-resume-1`：素材库含 6 条已确认素材（profile/2 段经历/项目/技能/教育）+ 1 条未确认（含 Kubernetes/数据治理 字样）+ 1 条已删除；目标 JD 关键词全部被已确认素材覆盖。跑 `draft` → 退出 0，输出独立文件 `resume-backend.md`（v1，sha256 与 JSON 一致），未确认/已删除素材内容不写入正文且 `materials.excluded.unconfirmed/deleted` 记 id，待补充清单为空；待补充清单之前每条列表项/小标题都以 `[素材:<id>]` 或 `[JD]` 结尾，正文包含 6 条已确认素材 id 与「出处索引」原话；命中 JD 关键词最多的要点排前（`主导交易系统重构…` 在 `维护订单后台日常需求` 之前）、命中多的经历条目排前（mat-exp-1 在 mat-exp-2 之前）；再生成一次 → 另存 `resume-backend-v2.md`（v2），旧文件字节不变。
- `acc-a-resume-2`：同样素材库 + 目标 JD 关键词 `["Node.js","Kubernetes","数据治理","Rust"]`（只有 Node.js 在已确认素材里有；未确认素材虽含 Kubernetes/数据治理，但不得参与匹配）。跑 `draft` → `pendingSupplement` 恰为 `Kubernetes / 数据治理 / Rust`，`matchedKeywords` 只有 `Node.js`；markdown 有「## 待补充清单」并逐条列出缺项；待补充清单之前的正文不含这三个词，`trace` 不含这些词（不编造）。

## 诚实边界（蓝图文案 ↔ 实现口径登记）

- 蓝图故事写「按 JD 关键词重排」：本实现是确定性的关键词匹配 + 命中数降序重排素材原文，不改写句子、不补写任何素材没有的内容（不做 LLM 润色，也不虚构数字）。
- 蓝图故事写「素材库有已确认经历」：素材库以 JSON 传入（`{ materials: [...] }` 或数组），确认态以素材项 `confirmed:true`（或 `status:"confirmed"`）表达；人侧口述收集流程 `us-h-seeker-narrate-experience` 的交互未在本包实现，本包只消费「已确认」素材记录。
- 「每段挂素材 id」：正文每条 heading/要点/段落末尾标 `[素材:<id>]`（目标岗位等 JD 来源标 `[JD]`），并附「出处索引」把素材 id 映回素材项 `source` 原话；素材项没有 `source` 时如实写「（素材库未记录原话出处）」。
- 「输出独立文件不覆盖旧版」：CLI 用 `flag:"wx"` 占位写新版本文件（`-v2`、`-v3`…），并发/重复运行也不会覆盖既有版本；不调用外部平台、不联网。
- 关键词抽取是确定性的词表/分词实现（中文能力词表 + 英文技术词去停用词），词表外的新词可在 JD JSON 里用显式 `keywords` 给出；不把未识别词当已匹配。

## Non-goals

- 不改 `product-blueprints/career.yaml` 的故事正文与 `status: ready`（不手改 verified，由 Tide gate / story verdict 按证据判定）。
- 不实现 `us-h-seeker-narrate-experience` 的口述收集与素材库写入交互，也不改 `jobseeker-presets` 仓的 `resume-writer` 技能文档。
- 不做 Word/PDF 转换（蓝图只要求 markdown），不接 BOSS/领英等外部平台。
- 不修改 `server.js`、`lib/rbac-host-routes.js`、`rbac/services/facet-host.json` 等宿主路由文件（避免与最新 main 集成冲突）。