# morning-brief-fleet Specification

## Purpose
TBD - created by archiving change morning-brief-fleet. Update Purpose after archive.

## Requirements

### Requirement: 晨报舰队模板 SHALL 声明四个岗位与其节奏

`fleet-packs/wire/morning-brief-fleet` SHALL 为一个 `category: "fleet"` 的 pack，`agents[]` 恰含
`brief-daily`、`anomaly-watch`、`contract-draft`、`chief-editor` 四个岗位（persona 随模板自带，
禁含 `{{...}}` 字面量），`fleet.members[]` 四员各自声明 `kpiSlots` 与 `cadence`（`Asia/Shanghai`，
三产出岗 07:40–08:00 错峰、主编 08:10 收口），`fleet.orchestration.edges` 含三条
`trigger` 与三条 `handoff`（三产出岗 → 主编）。

#### Scenario: 铸造与校验
- **WHEN** 运行 `cast_fleet_template.py wire/morning-brief-fleet` 并 `--check`
- **THEN** manifest 与铸造结果逐字段一致，`validate_manifest.py` 0 错误，en 显示面全覆盖

#### Scenario: 岗位工具面收窄
- **WHEN** 读 manifest 的包级 `mcpServers[].allowTools`（平台 pack-projection 按包级引用收窄工具面，`agents[].resources` 只承载人格资源子集，不是工具白名单位）
- **THEN** wire-build 引用只含草稿写面与读面工具（`wire_artifact_form_create`/`wire_artifact_record_view_create`/`wire_artifact_update`/`wire_artifact_get`/`wire_dataset_schema`），不含 publish；主编的拍板上报走舰队 MCP 的 `decision_escalate_to_owner` 桥（fleet 运行时自带），不要求 wire-build 侧 escalate 工具

### Requirement: 验收探针 SHALL 对真跑过的舰队打四类真判据

`paas-tide/scripts/probe-morning-brief.mjs` SHALL 接受 `--fleet <id> --api <base> --token <wgk-或会话>`
（或 `--from-env`），对舰队执行四类判据并给出四态退出码（0=pass、1=fail 点名、2=undetermined 基础设施不可达）：

1. 三产出岗在最近一个运行窗口内各有 `report_status` 记录，且所声明 KPI 槽位值 > 0；
2. `briefs`/`anomalies`/`drafts` 三类产物在 wire-build 读面可查，且 `kind=draft`、`source_ref` 三元组完整、`status_history` 无 `published`；
3. 主编晨报页存在，且其引用的关键数字与三岗最近报数逐项一致（不一致即 fail 并点名哪个数字）；
4. decisions 面存在 ≥1 条该舰队来源的待拍板项。

#### Scenario: 全绿
- **WHEN** 对一支真点火跑完的舰队跑探针
- **THEN** 四类判据全达，EXIT=0，stdout 打印每条判据的真实取值

#### Scenario: 负例——某岗未报数
- **WHEN** 舰队中 `anomaly-watch` 未产出报数（或被暂停）
- **THEN** 探针 EXIT=1，点名「anomaly-watch 无报数」而非笼统 fail

#### Scenario: 判不出≠通过
- **WHEN** 平台 API 不可达（超时/5xx）
- **THEN** 探针 EXIT=2，MUST NOT 退化为 pass

### Requirement: 探针 SHALL 登记进链条台账

`fd-infra-deploy/tools/chain-probes.json` SHALL 含 `morning-brief-fleet` 条目（owner、schedule、
判据种类、fail 时的点名口径），由 `chain-probes-gate` 每日机检覆盖。

#### Scenario: 台账登记
- **WHEN** 跑 `chain-probes-gate`
- **THEN** `morning-brief-fleet` 在册且与探针脚本声明的判据一致
