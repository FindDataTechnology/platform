---
stories: [us-node-memory-budget]
---
## Stories

- us-node-memory-budget — 节点内存预算

# Proposal: tide-node-memory-budget

## Why（用户 2026-12-13；24h 内两次整机失联的根因）

cheap-7 上全部 workload 的 memory **limits 合计 21792Mi = 物理内存（8130628Ki≈7.8G）的 281%**。
24 小时内两轮 OOM 风暴（午间 5h 失联、17:45-18:01 10 分钟失联）都由它引发：journal 里有
`livekit-server invoked oom-killer` + `global_oom` 铁证，OOM 扫到 sshd/tailscaled/kubelet
后整机失联、craw/law-api 公网 502。requests 也不少（~85% 物理内存）。

按 `criterion-must-fire-on-real-data`：本 change 的判据必须先在真实 OOM 数据上验证会
触发——journal 已有 17:45-18:01 的 global_oom 样本，实施时先跑一次检测判据确认报红。

## What Changes

1. **预算判据脚本**（`tools/check-node-memory-budget.py` 或仓内等价位置）：对每节点求
   `Σ limits.memory` 与 `capacity.memory` 比值，阈值 100% 绿 / 100-110% 黄（记录）/ >110% 红；
   同时扫描 `journalctl -k` 24h 窗口 `invoked oom-killer|global_oom` 计数，≥1 红并附末条 OOM 行。
2. **压 limits**：把 cheap-7 上各 workload 的 limits 调到总和 ≤100% 物理内存（优先砍超大
   limit 的浏览器族/livekit-test，不动 requests 语义；具体值由实施岗按现网 pod 清单决定）。
3. **负例**：起一个使总和超 110% 的 pod，必须被如实拒绝或预检判红（不是接受后进 OOM 循环）。
4. **不做**：不迁工作负载（那是 `tide-fleet-workload-evacuation`）；不改 requests 调度语义。

## 判据（对应蓝图 us-node-memory-budget A1-A3）

- A1 脚本对当前集群报红并点名 cheap-7（281%）；压完后同脚本报绿。
- A2 负例：总和超 110% 时拒收。
- A3 OOM 计数判据在 17:45-18:01 真实样本上触发（先跑一次确认红，再修）。
