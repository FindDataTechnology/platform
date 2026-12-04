# Tasks

## 1. 真分片

- [ ] 1.1 `gateway/fleet-scheduler.js` 的 `pickPlacement`：在余量降序之外加入分流约束，使 serving 车道余量过半时新 agent 落 runner-c（或按 weight/cap 让两台都接负载）。验证：连续部署若干 agent，runner-c 不再恒 0。
- [ ] 1.2 或按车道分流（serving vs 任务）：明确哪类 agent 落哪台，写入 AGENT_RUNNER_ROWS/descriptor。
- [ ] 1.3 跨机验证：一台 agent 在 runner-c 上跑一回合（A2A + visitor 车道各一），证明跨机代理落点不变式在真实流量下成立。

## 2. 验收

- [ ] 2.1 真机：board 上两台 runner 都有 children>0，跨机回合成功。
- [ ] 2.2 记录分片策略与依据。附证据。
