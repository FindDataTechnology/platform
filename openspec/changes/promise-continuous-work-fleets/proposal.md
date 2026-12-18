---
story: us-yzc-compose-team
---

# Proposal

## Why

宣传语承诺「多支 AI 团队同时替你工作」，但今天只有分散的舰队模板和晨报单点，没有把九大领域变成可机检的持续工作面：模板不等于值守，安装不等于点火，产物不等于可验收。用户已明确要求按宣传口径实现，而不是只做晨报一条。

## What Changes

- 定义跨领域持续工作基线：九大领域（软件研发 / ERP / 电商 / 投研 / 视频 / 法律 / 行业监测 / 教育 / 承诺市场）每域至少一支舰队作为持续工作载体，绑定角色、节奏、KPI 槽位、产物读面和拍板入口。
- 每支入选舰队必须真实例化并点火至少一轮，不能只停留于模板包可安装。
- 每支入选舰队必须有定时读者和四态探针：报数、产物、异常/关键结果、decisions 待拍板项；任一不达点名到岗/到产物，基础设施不可达退 2。
- 登记进 `fd-infra-deploy/tools/chain-probes.json`；未点火者只能 `probe_only`，不得标 `electrified`。
- 产出覆盖矩阵，逐域列出舰队、packId、实例、读者、探针、最近真判据结果；负例（暂停一岗）必须能判红。

## Capabilities

### New Capabilities
- `continuous-work-fleet`: 跨领域持续工作舰队的实例化、节奏值守、读者、探针与可机检验收契约。

### Modified Capabilities
- `agent-fleet-core`（如现有 spec）：不改变其调度机制，仅复用其成员/编队边/节奏语义；本 change 不修改其 requirements。

## Impact

- `fleet-packs/`：每域至少一支舰队模板的 cast/校验/发布；可能补 i18n 与工具白名单。
- `paas-tide/scripts/`：跨领域覆盖矩阵与探针脚本。
- `fd-infra-deploy/tools/chain-probes.json`：新增每域读者/探针登记。
- 壹座生产面：真 `from-template` 实例化 + 点火 + 真读面验收。
