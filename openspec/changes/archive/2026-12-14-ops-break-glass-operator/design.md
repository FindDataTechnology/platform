# Design: ops-break-glass-operator

## D1 为什么是「岗位」而不是「巡检脚本」

cheap-7 的五次循环证明了两件事：判据自动化（image-gc cron / kubelet）已经
存在，但**处置**没有归属。一个只报警不处置的系统在单机 k3s 上等于把 MTTR
外包给「谁在线」。岗位化的意义：处置动作有 owner、有 playbook、有证据链，
并且下一轮故障可以由 ACP agent 按同一份 playbook 执行（不是靠会话智力）。

## D2 最小工具面

operator 的 MCP 工具面 = 与其余岗相同的 memory 读面（查历史事故结论），
外加 playbook 技能里的命令清单。**不授予任何产品代码写权限**；它的写动作
是集群层的（kubectl/ssh），由 playbook 约束并以证据落盘为完成判据。

## D3 playbook 的安全线（从今天的事故反推）

- 删 pod 必须点名（12-03 空选择器删过 587 个 Job 的教训）；
- 清 sandbox 只清 `--state notready`（今天 rmp -a 误杀 6 个活 pod）；
- restart 前先取样（df/journalctl/taint），否则证据随重启消失；
- 阈值改动必须与该机常态水位对照（75 在 77-84 常态上两轮一循环）。

## D4 与 ops.yaml 的关系

us-disk-pressure-cycles 是本 playbook 的判据来源（A1/A2 直接引用）。本
change 不新建故事，只把「谁执行」补齐。
