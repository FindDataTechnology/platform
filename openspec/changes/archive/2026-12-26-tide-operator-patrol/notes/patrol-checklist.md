# 运维岗常设巡检清单（tide-operator-patrol）

> 每轮按 P1–P5 顺序执行；每段都必须满足「可复制判据命令 + 数值阈值 + 异常动作」。
> 判据输出写进当轮 `notes/patrol-<YYYYMMDD-HH>.md`（同一小时重跑覆盖同一份文件）。
> **全绿轮只写一行**：`全绿 <ISO 时间戳>`，不展开五段。

## P1 节点

- 判据命令：
  ```bash
  kubectl --context cheap get nodes -o wide
  ```
- 数值阈值：任一节点 `NotReady`，或 `kubectl --context cheap get --raw=/readyz` 非 `ok`。
- 异常动作：权限内——写 `operate` 卡并记入 `actions_taken`；控制面整机失联属权限外，写入 `escalated` 点名 owner，附探测命令与真实输出。

## P2 公网残留 5xx

- 判据命令：
  ```bash
  for d in platform facet mcp api auth auth-admin im paas-admin agent craw lex wire lawbench memory serving router token demo desk; do printf '%s ' "$d"; curl -s -o /dev/null -m 5 -w '%{http_code}\n' "https://$d.finddatatech.cloud/"; done
  ```
- 数值阈值：任一关键域名连续 **>15 分钟** 返回 `5xx`/`000` 即异常；节点 Ready 不代表服务恢复。
- 异常动作：确认是入口路由/后端 Pod 后，权限内当场重启/改配置并留痕；涉及控制面或集群级故障写入 `escalated` 点名 owner。

## P3 主检出同步

- 判据命令：
  ```bash
  git -C "$REPO" fetch gitee main -q && git -C "$REPO" rev-list --left-right --count HEAD...gitee/main && git -C "$REPO" status --porcelain | wc -l
  ```
- 数值阈值：`behind >0`（远端领先）即异常；同时记录 `ff-only` 同步失败次数与脏项数。
- 异常动作：**权限外**——不执行 `reset`、不清理工作区；写入 `escalated` 点名 owner，附 `behind` 数、脏项数、ff-only 失败行数。

## P4 提案池未点火

- 判据命令：
  ```bash
  for c in $(ls openspec/changes | grep -v '^archive$'); do n=$(node -e "/* task_ledger rows for change */" "$c"); echo "$c $n"; done
  ```
  或直接查台账：`SELECT change_id, COUNT(*) FROM task_ledger GROUP BY change_id`，对照 `openspec/changes/*/tasks.yaml` 的 mtime。
- 数值阈值：change 有 `tasks.yaml` 但 `task_ledger` **0 行** 且目录 **mtime >30 分钟** 即异常。
- 异常动作：权限内当场补点火：`node scripts/tide.mjs drive --first-dispatch --limit 3`，在 note 记下命令输出，并写入 `actions_taken`。

## P5 外部探针心跳

- 判据命令：
  ```bash
  stat -f '%Sm %N' -t '%Y-%m-%d %H:%M:%S' ~/.facet/ops-probe-state.json && date
  ```
- 数值阈值：状态文件 mtime 距今 **>10 分钟** 即异常（探针应每 120s 跑一轮）。
- 异常动作：检查 `launchctl print gui/$(id -u)/cloud.finddata.tide-ops-probe` 与日志 `~/.finddata/logs/tide-ops-probe.log`；权限内重新 `bash scripts/install-tide-ops-probe-launchd.sh --install`，仍失败写入 `escalated`。

## 2026-12-20 回放基线（实测）

- P2：`auth` / `auth-admin` / `im` / `paas-admin` = `502`，`demo` / `desk` / `lawbench` = `503`（7 个域名）。
- P3：主检出 `behind 37`，`ff-only` 同步失败 21 次，111 项脏。
- P4：4 个 change 零台账未点火（add-multi-host-fleet 等，按当轮台账点名 4 个 change id）。
- P5：探针心跳过期（外部探针尚未运行，状态文件缺失/过期）。

## 权限分界与报告槽位

- 权限内：补点火、写 notes、开 `operate` 卡、重装 LaunchAgent——当场处置并留痕。
- 权限外：主检出脏/分叉重置、带外动作、重启控制面——只写 `escalated` 并点名 owner，**不执行** reset/清工作区。
- 每轮 note 的 `report_status` 必须齐四槽位：`incidents_seen`、`actions_taken`、`evidence_paths`、`escalated`。
