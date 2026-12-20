# Design — tide-operator-outage-playbook

## Context

`tide-operator`（运维岗）在 `fleet-packs/tide/tide-coding-roles` 只有一份 `tide-node-incident-playbook`（DiskPressure / OOM 两形态，2026-12-13 六次事故固化）。2026-12-19 的 cheap-6 整机离线事故里，控制面自己没了：tailscale 掉线 37.7h、6443 不可达、k3s agent 反复 `dial tcp 100.64.0.13:6443: connect: connection timed out`、14 域 502/503。运维岗没有这一类 playbook，也没有被派过卡（`operate`=0）。

## Goals / Non-Goals

**Goals**
- `tide-operator` 的 skills 里有一本可复制执行的「控制面 / 节点整机离线」playbook，五段齐全。
- 判据从集群外成立（tailscale / TCP / agent 日志 / 公网探针），明写「不能只靠 kubectl 判控制面自己」。
- 分级与升级对象明确：带外动作只由人做，agent 只做只读取证与证据。
- 外部探针写的 `notes/probe-*.md` 必须先验收据再复跑，不直接采信。

**Non-Goals**
- 不改 DiskPressure / OOM 既有 playbook 内容（只加交叉引用）。
- 不写自动化修复；不做网络/存储/DB 的专门 runbook。
- 不发布新包版本到市场（发布是另一个动作；本 change 只要求 manifest 重铸与校验过，便于后续发版）。

## Decisions

- **D1 新 skill 而不是扩写旧 playbook**：故障族不同（节点活着 vs 整机离线），判据/升级路径/动作面都不同；混写会稀释旧 playbook 的 DiskPressure/OOM 判定。只加交叉引用。
- **D2 五段结构固定**：何时用 / 判据命令 / 分级与升级对象 / 带外动作清单 / 恢复后验证 + 证据格式。验收以「每段可复制命令」为准，禁止「视情况而定」。
- **D3 升级对象写到人**：L2 升级给 owner（带外动作只由人执行），L3 升级给 owner + 云控制台工单。符合现有安全线：restart/带外 类操作 agent 不碰。
- **D4 证据先验收据再复跑**：因为事故卡是外部探针自动开的，证据可能过期/误报；operator 必须复跑至少一条判据命令并记原始输出。
- **D5 i18n 四 locale 补齐**：`cast.json` 的 `i18n.en/ja/es/fr.skills[...].description` 一起加；否则 `check_en_coverage.py` 或全 locale 门会掉。

## Benchmark 对照

- frontier：Google SRE on-call playbook / Incident Command（症状分类 runbook + escalation 路径 + 先取证）。
- gap：我们运维岗只有盘压/OOM 两类；整机离线是空白。
- lead_criterion：用 12-19 真实样本（tailscale offline + 6443 timeout + agent 日志）逐条跑第一段判据命令，每条有可判读输出与判定。

## Risks / Trade-offs

- [playbook 与真实环境漂移] → 带「最近实测：2026-12-20」，由 reader 巡检（后续 change）。
- [包体积/行预算] → 新 skill 正文控制在 ~60 行内；不外扩无关条目。
- [跨仓：fleet-packs 不在 paas worktree] → 沿用 add-tide-norm-injection 先例：paas 侧交付 notes/（含 fleet-packs 提交 sha）+ 命令判据 `../fleet-packs/...`。

## Migration Plan

1. 改 `template.json`（skills + tide-operator.resources.skills + persona 一句）与 `cast.json`（四个 locale 的 skills 描述）。
2. `cast_fleet_template.py tide/tide-coding-roles --check` 会红（manifest 未重铸）→ 真铸 `--no-registry-check` → `validate_manifest.py`、`check_en_coverage.py` 过。
3. 回滚：`git revert` fleet-packs 提交 + 重新铸回 manifest。

## Anti-goals（做错即失败）

- playbook 里出现「视情况而定」这类不可执行的句子。
- 判据只有 kubectl（控制面离线时它必然超时，等于没有判据）。
- 带外动作写成 agent 可执行步骤（必须写明只由人做）。