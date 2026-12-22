---
lane: deep
stories: [us-control-plane-outage-playbook]
---

## Stories

- us-control-plane-outage-playbook — 运维岗有控制面/节点整机离线的处置手册

# Proposal: tide-operator-outage-playbook — 运维岗补「控制面/节点整机离线」的 playbook

## Why

- **2026-12-19 07:11 → 12-20 20:52（≈37.7h）cheap-6 整机离线**：控制面 + etcd 节点从 tailnet 消失、6443 不可达、k3s agent 持续 `dial tcp 100.64.0.13:6443: connect: connection timed out`、14 个公网域名 502/503。现有 `tide-operator` 的 playbook（`tide-node-incident-playbook`）只覆盖 DiskPressure / OOM 两形态；**没有「控制面/节点整机离线」这一类**——判据、升级对象、带外动作清单、恢复后验证都缺。事故记录：`docs/incident-2026-12-20-cheap6-control-plane-outage.md`。
- **目标契约**：`product-blueprints/ops.yaml` v12 的 `us-control-plane-outage-playbook`（A1/A2/A3）。
- **benchmark**：frontier = Google SRE on-call playbook / Incident Command（按症状分类的 runbook + 明确的 escalation 路径 + 「先取证再动手」）。gap = 我们运维岗只有盘压/OOM 两类 playbook，遇到「整机离线」时判据与升级链全空白（这次全靠主人手工发现）。lead_criterion = 给定「控制面离线」的真实样本（tailscale offline + 6443 timeout + agent 日志），playbook 第一段每条命令都有可判读输出与判定，且明写「控制面不在集群内，不能只靠 kubectl 判它自己」。
- **为什么现在**：`tide-operator-dispatch-channel` 在接线 + `ops-external-probe-operator-cards` 会把事故开成 `operate` 卡；卡落到 operator 手里时得有这本手册，否则还是得人手工判断。
- **非目标**：不写自动化修复；不覆盖网络/存储/数据库的专门故障（各有自己的 runbook）；不改既有 `tide-node-incident-playbook` 的 DiskPressure/OOM 内容，只加交叉引用。

## What Changes

1. **新增 skill** `tide-control-plane-outage-playbook`（写进 `fleet-packs/tide/tide-coding-roles/template.json` 的 `skills[]`，并挂到 `tide-operator.resources.skills`）：
   - **何时用**：收到 `kind=operate` 的事故卡且证据显示「节点从 tailnet 掉线 / 6443 不可达 / API 超时 / 多域 502」；或 `tailscale status` 看到节点 offline 超过 2 轮。
   - **判据命令（可复制）**：`tailscale status --json`（筛 Online=false）、`nc -z -G 3 100.64.0.13 6443`、`journalctl -u k3s-agent -n 50 --no-pager | grep -E 'Failed to connect to proxy|dial tcp'`、公网 16 域名探针一行命令；并明确「控制面离线时 kubectl 超时是预期，不能只靠 kubectl 判它自己」。
   - **分级与升级对象**：L1 单节点 NotReady（其余 Ready、API 可用）→ 走 `tide-node-incident-playbook`；L2 控制面节点 offline / 6443 不可达 → 立刻升级给 owner（带外动作只由人执行）；L3 多节点 / etcd 不可恢复 → owner + 云控制台工单。
   - **带外动作清单（只给人）**：云控制台看实例状态 → 重启/开机 → 确认 tailscale 恢复后 6443 监听 → 记录重启前后内核日志。
   - **恢复后验证**：tailscale → 6443 → `kubectl get nodes` → 清尸体 → 复测域名 → 重发发布门。
   - **证据格式**：`notes/op-<ts>.md` 先「计划段」后「执行段」；判据命令原文 + 真实输出；三行结论（看到什么 / 做了什么 / 验证了什么）；先验收据再复跑至少一条判据命令。
   - 带「最近实测：2026-12-20」。
2. **sync 描述**：`template.json` 的 `tide-node-incident-playbook` 的「何时用」加一句「若是整机离线/控制面不可达，转 `tide-control-plane-outage-playbook`」；`tide-operator` persona 加一句「判据先在集群外（tailscale / 端口 / agent 日志）成立，再谈集群内」。
3. **i18n 副轨**：`cast.json` 的 `i18n.{en,ja,es,fr}.skills['tide-control-plane-outage-playbook'].description` 补齐（保持 `check_en_coverage.py` 与全 locale 覆盖）。
4. **重铸**：`python3 tooling/cast_fleet_template.py tide/tide-coding-roles --no-registry-check` → `manifest.json`；`validate_manifest.py` 与 `check_en_coverage.py` 过。

## Capabilities

### New Capabilities
- `operator-outage-playbook`: 运维岗的「控制面 / 节点整机离线」playbook 契约（五段 + 外部判据 + 先验收据再复跑）。

### Modified Capabilities
- 无

## Impact

- `fleet-packs/tide/tide-coding-roles/template.json`、`cast.json`、`manifest.json`（重铸产物）；波及 `fleet-packs` 提交与包版本号。
- `paas-tide` 侧只留 `openspec/changes/tide-operator-outage-playbook/notes/`（记录 fleet-packs 提交 sha 与校验输出）。
- 发布：manifest 变更后需按包发布流程出新版本（mcp registry 恢复后发布门可通过）。