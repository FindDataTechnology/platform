---
stories:
  - us-wx-run-any-ai-workload
  - us-wx-one-plane
  - us-wx-lease-fair
  - us-wx-managed-infra
  - us-wx-deliverable
---

## Stories

- us-wx-run-any-ai-workload — 任何 AI 能力一次声明即上线运行
- us-wx-one-plane — 一个平面看清并管住所有线上运行
- us-wx-lease-fair — 租约与配额：单租户不饿死别人，故障租约可回收
- us-wx-managed-infra — 纳管其他 AI 原生基础设施（契约接入，不夺产权）
- us-wx-deliverable — 公有云、私有化、多机同形交付

# Proposal: wanxing-ai-native-cloud-infra — 萬星定位调整为 AI 原生云端基础设施（蓝图 v4 + 口径同步）

## Why

- **2026-12-25 用户定位裁定**：「萬星的产品定位和产品目标要调整成 ai native 的云端基础设施，应该能够负责 ai 的线上运行，最好还能管理其他的线上运行，比如 ai native 的相关基础设施」。同轮确认两条默认口径：① 纳管 = 契约纳管（不夺产权，ADR-0005 借用契约纪律不动）；② 首批纳管顺序：agent-runner 机群 → 词元/模型网关 → 记忆 + 共享工作区 → 沙箱/执行机 → 抓取/数据作业。
- **旧口径互相打架**：`product-blueprints/wanxing.yaml` v3 的 vision 是「agent 能力的服务市场」、O1 是「服务目录可见」；`fd-wanxing/PRODUCT.md` 写「它是运行面，不是市场面」；`web/public/domains.json` 的 distinct 写「Agent 服务市场」；`CONTEXT.md` 写「agent 对外服务平台」。本次把四处统一到 AI 原生云端基础设施。
- **不是无源之水**：门面（准入+结算）、fleet-observer（事件主干+rollup）、多 harness 的 agent-runner（借用契约）、词元、registry、共享工作区、记忆均已存在；`docs/program/execution-plane-hardening.md` 已点出五缺口（密度、租约与公平、配置面、记忆统一、容量观测）。

## What Changes

1. `product-blueprints/wanxing.yaml` v3 → v4
   - vision：AI 原生的云端基础设施：负责 AI 的线上运行，并把其他 AI 原生基础设施的线上运行纳管到同一个平面。
   - outcomes 重写 O1–O4：上线即运行 / 一个平面管所有线上运行 / 纳管其他 AI 原生基础设施 / 可交付。
   - roles 增加 `r-infra-owner`（被管基础设施的主人）；out_of_scope 钉死四条边界（不做通用 IaaS、不做模型训练托管、不做建管编排、不做市场分发）＋ 不夺被管基础设施产权。
   - 新增 5 条 draft 故事（挂本 change）：`us-wx-run-any-ai-workload`、`us-wx-one-plane`、`us-wx-lease-fair`、`us-wx-managed-infra`、`us-wx-deliverable`；旧 10 条故事全部保留 active（目录/治理面降为入口与治理能力）。
2. `product-blueprints/wanxing-runtime.yaml` v2 → v3：作为运行面能力面对齐定位（vision 改运行面口径、新增 O5 多负载共用同一运行面契约、problem 去 agent 专属措辞）；3 条故事不改。
3. `CONTEXT.md` 萬星词条、`web/public/domains.json` 与 `facet/web/public/domains.json` 的 wanxing 定位字段（label / tagline / intro / dossier.problem / outcomes / distinct）同步。
4. 跨仓：`fd-wanxing/PRODUCT.md` 的 Product Purpose / Positioning 同步（隔离 worktree `fd-wanxing-wanxing-cloud-infra-wt`，分支 `blueprint/wanxing-ai-native-cloud-infra-20261225`）。
5. 影响报告：`notes/blueprint-impact.md`（`node scripts/tide-blueprint.mjs triage --from origin/main --to HEAD` 实跑输出）。

## Capabilities

### New Capabilities
- 无（本次是产品定位 / 蓝图修订，不改运行时能力）

### Modified Capabilities
- 无（`.openspec.yaml` 标 `skip_specs: true`）

## Impact

- 蓝图：`product-blueprints/wanxing.yaml`（v3→v4，+5 故事）、`product-blueprints/wanxing-runtime.yaml`（v2→v3，outcomes +O5）。
- 文档/目录：`CONTEXT.md`、`web/public/domains.json`、`facet/web/public/domains.json`；跨仓 `fd-wanxing/PRODUCT.md`。
- 非目标：不改代码、不改门面/观测/runner 实现、不立纳管实现卡（新故事 draft，由 storyGaps / deepen 承接）。
- 影响报告：见 `notes/blueprint-impact.md`（triage 档位 A 增补 · requiresChange no；本 change 仍按用户拍板承载这次定位改写）。