# facet-board-dispatch Specification

## Purpose
TBD - created by archiving change facet-local-board. Update Purpose after archive.

## Requirements

### Requirement: 看板可派发 tide 波次

看板 SHALL 能对一个 facet 舰队发起波次派发：选中若干 change（或交由既有分簇）→ 写入 task 台账 → 派发执行。派发 SHALL 复用既有 tide 引擎（`dispatchOffered`/conductor）与**同一个** `fleets.db` 台账，MUST NOT 新造第二套台账或第二套执行器。

#### Scenario: 从看板发起一波

- **WHEN** 在看板对一个舰队提交波次派发（含若干 change）
- **THEN** 该波次的 task 落 `fleets.db` 台账，逐任务返回执行结果（done/blocked 及其 gate 结论），与 `tide status` 读到的一致

#### Scenario: 无 change 不空跑

- **WHEN** 派发请求未给出任何可执行 change
- **THEN** 如实返回"无可派发项"，MUST NOT 起一个空波次冒充成功

### Requirement: 看板可对单个岗位派活

看板 SHALL 能对某岗位派一句话任务：定位该岗位来源的 pack/role，经**既有 ACP 底座**（`facet chat --harness acp --json`，与 tide runner 同一条）执行一轮并返回结果。MUST NOT 新造执行器；MUST NOT 把"进程起了"当作"派发成功"。

#### Scenario: 单岗派活一轮

- **WHEN** 在看板对某岗位提交一句话任务
- **THEN** 经 ACP 子进程执行一轮，返回该轮 `ok`/`text`/`stopReason`/`sessionId`；非 `end_turn` 或 `ok:false` 时如实回传，不记成功

#### Scenario: 前置缺失如实报缺

- **WHEN** 本机无 ACP agent 或无 provider 凭据
- **THEN** 返回明确原因（缺哪个二进制 / 哪把键），MUST NOT 静默失败或假装已派发

### Requirement: 看板呈现任务级进度

看板 SHALL 呈现任务级读面（task_ledger：taskId / change / status / gate 判定 / 卡点原因 / 事件），与波次泳道（cluster 级）并存互补，数据来自同一 `fleets.db`。

#### Scenario: 任务卡可见 gate 结果

- **WHEN** 一波派发后打开看板任务面
- **THEN** 每个任务显示其状态与 gate 判定（通过/未通过/未判），卡住的能读到原因
