# 证据：education.edu-catalog-watch → edu-watch-sentinel（dry-run ready）

- 工作包：`pkt-001` · Sprint `run-ability-layer-rollout-20261230-015425-1`
- 蓝图故事：`us-ability-education-catalog-watch`（`product-blueprints/ability-layer.yaml`，保持 `status: draft`，由 Tide 结算）
- 基线提交：`8f2fa5c0df0aa69302c060a216bac156aac8cc01`
- 采集时间：2026-12-30 02:04 CST

## 技能路径

- `docs/vertical-packs/skills/edu-watch-sentinel/SKILL.md`（6685 bytes，sha256 `09c3977b32fa7cc13c2f10d4f20b42e3e8c5de4d02e725577b30ae904738b13d`）
- front matter：`name: edu-watch-sentinel`、`description` 非空（说明订阅盯梢职责与写面边界）；正文无 `TODO`/`TBD`/`FIXME`/`__REQUIRED__` 占位符。
- 正文覆盖（对应 `acc-ability-education-catalog-watch-2`）：
  - **触发场景**：「何时用」列明订阅增量/更新/撤回巡检、周期回合、调整盯梢范围三类触发，并区分不适用场景；
  - **每回合逐条目输出**：工作流第 6 步与「输出格式」要求新资源/更新/撤回三类清单逐条目给出类别（清单类别 + 素材类型）、目标标识（`resource_id` / 订阅目标标识）与观测值（许可层、`as_of`、`marked_state`、变化字段旧值 → 新值）；
  - **零增量照记台账不静默**：工作流第 7–8 步要求零增量回合仍输出「新资源 0 / 更新 0 / 撤回 0」并记一行台账（时间、订阅范围、扫描计数、通道最新 `as_of`、空结果 `reason`），并按 `reason` 区分无命中与通道故障；
  - **写面边界**：唯一写面为 `edu_subscribe` / `edu_unsubscribe`（仅碰订阅表），禁止其它写工具或旁路写入；
  - **缺订阅工具如实阻塞**：未连接 `edu-catalog` 或未暴露 `edu_subscribe` / `edu_unsubscribe` 时输出 `BLOCKED: 缺少订阅工具（edu_subscribe / edu_unsubscribe）`，不得伪造「已订阅/已退订」结果。

## dry-run 命令与实际结果

```bash
node scripts/ability-domain-import.mjs \
  --skills-dir docs/vertical-packs/skills \
  --report /tmp/ability-education-import-report.json
```

实际输出（exit 0）：

```json
{
  "schema": "ability-import-summary/1",
  "mode": "dry-run",
  "totals": { "declared": 33, "ready": 1, "blocked": 32, "missingSkills": 136 },
  "report": "/tmp/ability-education-import-report.json"
}
```

报告 `/tmp/ability-education-import-report.json` 中 `edu-catalog-watch` 项（`ability-import-report/1`）：

```json
{
  "id": "edu-catalog-watch",
  "domain": "education",
  "packId": "FOiQib_-akGSs2Z7A6ptSQ",
  "version": "1.0.0",
  "status": "ready",
  "missingSkills": [],
  "skills": ["edu-watch-sentinel"],
  "mcpServers": [],
  "digest": "e707302a110815285f6bc5d0d44436e4951891edcce56ccbde85832b2e7e3f3b"
}
```

- `status=ready`、`missingSkills=[]`、`skills` 含 `edu-watch-sentinel`（满足 `acc-ability-education-catalog-watch-1`）。
- 由同一 `buildDomainImport` 重建 `edu-catalog-watch` manifest 并调用 `validateAbilityManifest`：`{"ok":true,"errors":[]}`。
- 同份报告里 education 其它 ability 的实际状态（如实记录，不属于本包范围）：`lesson-preparation` = `blocked`（缺 `edu-lesson-plan`、`edu-quiz-rubric`、`edu-license-audit`、`edu-classroom`），`learning-coach` = `blocked`（缺 `edu-tutor`、`edu-learn-coach`）——这些技能正文不在本仓 `docs/vertical-packs/skills`，本次只使用 `--skills-dir docs/vertical-packs/skills` 的 dry-run 如实标 `blocked`，不伪造 ready。
- 说明：`mcpServers` 为空是因为 `objects/skills-catalog.json` 尚无 `edu-watch-sentinel` 条目（本包按约束不改该文件）；工具面（`edu-catalog` 五工具）写在 SKILL.md 正文，清单仍通过 `validateAbilityManifest`。

## 回归测试

```bash
node scripts/test-ability-domain-import.mjs
```

实际结果（exit 0）：`tests 8 / pass 8 / fail 0 / skipped 0`（1.67s），覆盖 dry-run ready/blocked 切分、manifest 校验、apply 发布/跳过、`--base-url` 取正文与失败非零退出、pack abilityRefs 回写幂等。

## 改动范围（对应 `acc-ability-education-catalog-watch-3`）

- 新增：`docs/vertical-packs/skills/edu-watch-sentinel/SKILL.md`
- 新增：`docs/tide/sprints/fast-sprint-ability-layer/evidence/edu-catalog-watch.md`（本文件）
- 补全：`docs/tide/sprints/run-ability-layer-rollout-20261230-015425-1/pkt-001-change-summary/instance.json`（Tide 必选对象文档）
- 未修改：`web/public/domains.json`、`objects/skills-catalog.json`、`product-blueprints/ability-layer.yaml`、历史归档/台账、其它技能目录或共享文档。
- `architecture-impact` 对象 `when=architecture_changed` 未触发（改动不涉及架构路径），故未生成，由 Tide 门禁按 not_applicable 处理。

## 线上 apply 留待集成后执行

本包**未执行** `ability-domain-import.mjs --apply`，也**未**调用线上 `/api/abilities` 或 `/api/abilities/resolve`：按 `docs/tide/sprints/fast-sprint-ability-layer/README.md`「集成后流程」，4 条 dry-run 重跑确认 ready 后，再由集成阶段按 `docs/ability-layer.md` §6 统一执行线上 `--apply`（只发布 ready 版本）并抽验 resolve；本次 dry-run 不读取也不写入任何生产凭据。