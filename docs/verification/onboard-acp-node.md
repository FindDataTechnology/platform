# 把一台 Windows 机器接成 doubao-acp 执行节点

多机执行面要真能用，前提是每台机器都作为一个节点挂在同一个 PG work 账本上、带 `doubao-acp` 能力、并且**真的有心跳**。此前这套动作是"一台机器一遍手工流程"，每接一台都要重踩同一批坑。现在收敛成一条命令：

```bash
# 只预检，不动机器（CLI 是否真装了、是否真登录、有没有 bash、台账现状）
scripts/onboard-acp-node.sh check xinru2-win

# 完整接入：预检 → 停同机旧节点 → 下发 bootstrap → 注册 → 台账验收
SSH_IDENTITY=~/.ssh/windows-admin-control \
  scripts/onboard-acp-node.sh onboard xinru3-win --node-id win-xinru3 --root C:/facet/root
```

## 验收口径（不看"台账里有这个 nodeId"）

`onboard` 的最后一步要求同一时刻满足三条，否则判失败：

1. `status == online`
2. `capabilities` 里含 `doubao-acp`
3. `heartbeatAt` 距现在 ≤ 90s（新鲜心跳）

第 3 条是必须的：节点进程死掉后，账本里的节点记录还会留着一段时间，只看"有这个 nodeId"会把残留心跳当成成功——这个误判在本脚本自测时真实出现过一次（bootstrap 启动失败、节点进程没起来，台账仍显示该节点，脚本先报 PASS）。

## 三个已知坑（已写进脚本，不用再踩）

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 远端 PowerShell 输出断在第一条外部命令 | `powershell -` 从 stdin 流式读脚本，脚本里调外部 exe 时子进程继承并吞掉还没读的脚本 | 改用 `-EncodedCommand`（UTF-16LE base64）下发 |
| `ok` 匹配不上、空字符串被判非空 | Windows 侧输出是 CRLF | 解析前剥 `\r` |
| `Permission denied (publickey,password...)` | 重装过的机器 ssh config 里没有 IdentityFile，`BatchMode` 下不尝试密码 | `SSH_IDENTITY=<私钥>` 显式指定，并加 `IdentitiesOnly=yes` |

另外两条与脚本无关但接机器时必须记住：桌面版豆包登录 **不等于** CLI 登录（登录态 DPAPI 绑定机器/用户，拷目录带不过来，必须在目标机 RDP 会话里 `doubao login --qr=png`）；机器没有 Git Bash 也不影响，`bootstrap-facet-node.ps1` 会生成纯 cmd 启动器。

## 实测（2026-12-31）

- `check xinru2-win`：全绿（CLI `doubao 2.41.1` 已登录、无 bash 仅 WARN）。
- `onboard xinru3-win`：`BOOTSTRAP_EXIT=0`，验收 `win-xinru3 online，心跳 90s 前，能力含 doubao-acp`。
- 三台 ACP 节点心跳：`win-admin` 3s、`win-xinru2-acp` 18s、`win-xinru3` 70s，均在线且带 `doubao-acp`。
