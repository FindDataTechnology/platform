# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/resume-draft.js`（纯函数内核：已确认素材过滤 `normalizeMaterials` / JD 关键词抽取 `extractJdKeywords` / 草稿生成 `buildResumeDraft`：按 JD 关键词重排、每段挂素材 id、出处索引、待补充清单）
- [x] 1.2 新增 `scripts/resume-draft.mjs`（CLI `draft`：`--materials` / `--jd` / `--out-dir` / `--name` / `--role` / `--now` / `--json`；`flag:"wx"` 写独立版本文件 `resume-<slug>.md` → `-v2.md` → `-v3.md`，绝不覆盖旧版）
- [x] 1.3 新增 `lib/resume-draft.test.mjs`（7 条单测：关键词抽取、素材确认过滤、acc-a-resume-1/2 内核、CLI 端到端版本递增与错误面）
- [x] 1.4 在 `scripts/test-career-stories.mjs` 新增 `us-a-resume-draft.acc-a-resume-1` / `acc-a-resume-2` 两条真跑 CLI 场景判据（临时目录、不联网、不写用户目录）
- [x] 1.5 新增 `openspec/changes/career-resume-draft-evidence/acceptance.yaml` 与 `specs/career-resume-draft-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `acc-a-resume-1` / `acc-a-resume-2`
- [x] 1.6 在 `product-blueprints/career.yaml` 为 `us-a-resume-draft` 登记 `links.changes: [career-resume-draft-evidence]`，蓝图 version 14→15、updated 2026-12-29 并追加 history v15（故事正文、两条验收场景与 `status: ready` 不变）

## 2. 验证

- [x] 2.1 `node scripts/test-career-stories.mjs --story us-a-resume-draft --scenario acc-a-resume-1` → pass（exit 0）
- [x] 2.2 `node scripts/test-career-stories.mjs --story us-a-resume-draft --scenario acc-a-resume-2` → pass（exit 0）
- [x] 2.3 `node --test lib/resume-draft.test.mjs` → 全绿
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs career-resume-draft-evidence` → 2 scenario declaration(s) valid
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → OK — 23 story(ies), version 15
- [x] 2.6 `/opt/homebrew/bin/openspec validate career-resume-draft-evidence --strict` → valid
- [x] 2.7 `biome check`、`node --check`、`git diff --check` 通过

## 3. 诚实边界 / 未做（不改故事状态）

- [x] 3.1 蓝图故事 Given 写「素材库有已确认经历」：本实现消费 JSON 素材库中 `confirmed:true`（或 `status:"confirmed"`）且未删除的素材，不实现口述收集交互（`us-h-seeker-narrate-experience`），不伪造人侧确认 — 已钉：`lib/resume-draft.test.mjs`「3.1 诚实边界…」验证 `status:"confirmed"` 放行、无确认字段/`status:"pending"` 与 `status:"deleted"`/`confirmed:true + deleted:true` 一律排除且正文与出处索引不泄露，CLI 运行前后素材库字节不变（不回写确认）
- [x] 3.2 蓝图故事写「按 JD 关键词重排」：本实现按关键词命中数确定性重排素材原文，不改写句子、不补写素材没有的内容（不做 LLM 润色） — 已钉：`lib/resume-draft.test.mjs`「3.2 诚实边界…」验证同输入同 `now` 两次构建 deepEqual 且 markdown 一致、经历/项目要点去掉 `[素材:<id>]` 标注后逐字等于素材 `bullets`、trace 条目不出现素材外文本、同分保持原序
- [x] 3.3 关键词抽取走确定性词表/分词；词表外的新词可由 JD JSON 显式 `keywords` 给出，不把未识别词当已匹配 — 已钉：`lib/resume-draft.test.mjs`「3.3 诚实边界…」验证纯文本 JD 中词表外「混沌工程」不被自动抽取/匹配也不进待补充清单；JD JSON 显式 `keywords` 给出后素材缺失 → 待补充清单、素材确有 → 命中写入正文，抽取结果多次调用一致
- [x] 3.4 故事 `status` 保持 `ready`，不手改为 verified；是否升 verified / 归档留给 Tide gate/verdict 与流程门 — 已核：`node scripts/check-product-blueprint.mjs --strict product-blueprints/career.yaml` → `OK — 23 story(ies), version 15`；`node scripts/tide-blueprint.mjs list --json --product career` → `us-a-resume-draft.declaredStatus/verdict=ready`、`scenarioCoverage 2/2`、`gateVerdict=null`；本包未改 `product-blueprints/*.yaml`，归档按 `openspec archive` 流程门执行（status 保持 ready）

## Workflow follow-up

- 归档 `career-resume-draft-evidence` 时按流程把 `specs/career-resume-draft-evidence/spec.md` 合并进 `openspec/specs/`。
- `product-blueprints/career.yaml` 的 `us-a-resume-draft` `status` 保持 `ready`，由 Tide gate/verdict 按场景证据结算。