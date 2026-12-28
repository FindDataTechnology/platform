# Delta for gov-politics-dossier-timeline-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-dossier-timeline`（实体档案的时间线可扩读）的两条验收场景口径与可复跑证据边界：复用本仓既有 `lib/entity-dossier-timeline.js` 实现与 `scripts/test-gov-politics-stories.mjs` 场景探针，不伪造未运行的探针或假归档。

## ADDED Requirements

### Requirement: 档案时间线按时间排序、每条带来源，展开条数与档案计数一致

`lib/entity-dossier-timeline.js` 的 `expandDossierTimeline(dossier)` SHALL 把 `us-gov-entity-dossier` 上游实体档案展开为完整时间线：事件按解析后的时间升序排列（同时间保持档案顺序，时间不可解析者留在末尾并标 `undated: true`），每条 MUST 携带归一化来源 `{id, label, url}`（无来源记录保留并标 `source_missing: true`，不编造出处）；返回的 `count` MUST 等于展开事件条数并与档案声明计数 `declared_count` 对照（`count_matches`），不一致 MUST 显式暴露而非静默抹平；任何记录 MUST NOT 被静默丢弃。

#### Scenario: 乱序档案展开为按时间排序且每条带来源的完整时间线（acc-gov-tl-1）

- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-dossier-timeline --scenario acc-gov-tl-1`
- **THEN** 退出 0；读取 `test/fixtures/gov/entity-dossier.json`（`counts.events=6`，输入事件故意乱序），展开后 `count=6`、`declared_count=6`、`count_matches=true`，6 条事件按 `time_ms` 升序排列（`ev-2020-06-15 → ev-2021-09-20 → ev-2022-01-10 → ev-2023-03-01 → ev-2023-03-05 → ev-2024-11-03`），每条时间可解析且带 `source.id` 与 `source.label`

### Requirement: 来源冲突的两条记录并排保留两侧读数，不静默丢弃其一

同一事实存在来源冲突（共享 conflict key / claim id，或同标题跨来源读数或时间不一致）时，`expandDossierTimeline(dossier)` SHALL 把冲突记录成组：所有冲突记录 MUST 留在时间线内并标注所属冲突组（`conflict.id` / `conflict.status="conflict"`），`conflicts[].readings[]` MUST 逐条保留各来源的读数（`event_id` / `source` / `reading` / `time` / `time_ms`），不得静默择一或丢弃；来源一致的同键记录 MUST 视作相互印证而非冲突。

#### Scenario: 来源冲突两记录并排标注两来源各自读数且均留在时间线（acc-gov-tl-2）

- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-dossier-timeline --scenario acc-gov-tl-2`
- **THEN** 退出 0；档案样例中 `conflict_key=bill-vote-2023` 的两条记录（甲通讯社 `2023年3月1日表决通过`、乙通讯社 `2023年3月5日表决通过`）形成 1 组 `status="conflict"` 冲突组，`readings.length=2`、来源两侧不同、读数两侧不同，两条记录均在 6 条时间线内且都标注同一冲突组 id

### Requirement: 故事场景判据以可复跑探针执行为证据

`us-gov-dossier-timeline` 的两条场景判据 SHALL 由仓内可复跑命令（`node scripts/test-gov-politics-stories.mjs --story us-gov-dossier-timeline --scenario acc-gov-tl-N`）直接调用真实实现产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；不得以静态文案 grep 或假归档替代运行结果。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-dossier-timeline-evidence`
- **THEN** 2 条场景声明 valid；`product-blueprints/gov-politics.yaml` 的 `us-gov-dossier-timeline` 的 `links.changes` 含 `gov-politics-dossier-timeline-evidence` 且故事状态仍为 `draft`