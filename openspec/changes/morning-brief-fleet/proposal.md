---
story: none
story_exempt_reason: "纯工具/测试基建：交付面=舰队模板 + 验收探针（机制面），用户故事归属 fleet-packs 供给面，非产品界面"
---

# Proposal: morning-brief-fleet

## Why

对外宣传的主场景承诺是「早上打开就已经是：昨天的日报写好了，异常数据标红了，十份合同初稿等你点头」。
今天这句话没有任何一条可机检的落地：没有一支舰队按时醒来产出这三样东西，也没有任何探针能证明
「打开时它们真的已经在了」。宣传与执行面之间是断的。

## What Changes

1. **新舰队模板 pack**（`fleet-packs/wire/morning-brief-fleet`，category=fleet）：
   - `brief-daily`（日报岗）：每晨汇总昨日各线报数，产出「昨日日报」草稿（wire-build 写面，source_ref 三件套），KPI 槽位 `briefs_written`；
   - `anomaly-watch`（异常监测岗）：对照数据源最新观测值与基线，逐条判异常并标红，产出异常清单，KPI 槽位 `anomalies_flagged`；
   - `contract-draft`（合同初稿岗）：按待办合同清单批量起 **10 份**初稿草稿（接收方审阅，不直发），KPI 槽位 `drafts_ready`；
   - `chief-editor`（主编岗）：汇总三岗 `report_status` 报数与草稿，产出「晨报」页，把需要主人拍板的事项 `escalate` 进 decisions；报数缺位的岗如实标「未收到」。
   编队边：`trigger(cron 每日 07:40/07:50/08:00 Asia/Shanghai)` → 三岗，三岗 handoff → 主编（08:10）。
2. **验收探针 `scripts/probe-morning-brief.mjs`**（四态退出码，登 `fd-infra-deploy/tools/chain-probes.json`）：
   对一支真跑过的舰队打真判据——①三岗昨日时段内各有 `report_status` 记录且 KPI 槽位非零；
   ②`briefs/anomalies/drafts` 三类产物在 wire-build 读面可查（kind=draft、source_ref 完整、无 published）；
   ③主编晨报页存在且引用的数字与三岗报数一致；④decisions 有 ≥1 条待拍板项。
   任一不达 → EXIT=1 并点名是哪一岗/哪一产物；基础设施不可达 → EXIT=2（判不出≠通过）。
3. **本地验证**：探针先对本地起的一支舰队跑通（`from-template` → 手动点火一轮 → 探针 PASS），再产报告。

## 判据（验收）

- `cast_fleet_template.py --check` 逐字段一致；`validate_manifest.py` 0 错；en 全覆盖。
- 探针在「故意不点火」的舰队上 EXIT=1 并点名缺哪一岗（负例自证）。
- 本地点火一轮后探针 PASS 四态里三种（pass/fail/undetermined 各跑过一次）。
