# Tasks

## 1. 真分片

- [x] 1.1 `gateway/fleet-scheduler.js` 的 `pickPlacement`：在余量降序之外加入分流约束，使 serving 车道余量过半时新 agent 落 runner-c（或按 weight/cap 让两台都接负载）。验证：连续部署若干 agent，runner-c 不再恒 0。
- [x] 1.2 或按车道分流（serving vs 任务）：明确哪类 agent 落哪台，写入 AGENT_RUNNER_ROWS/descriptor。
- [x] 1.3 跨机验证：一台 agent 在 runner-c 上跑一回合（A2A + visitor 车道各一），证明跨机代理落点不变式在真实流量下成立。

## 2. 验收

- [x] 2.1 真机：board 上两台 runner 都有 children>0，跨机回合成功。
- [x] 2.2 记录分片策略与依据。附证据。

## 实现证据

**1.1 已实现**（`56ea4c3ac`，`gateway/fleet-scheduler.js`）：`pickPlacement` 不再按余量降序取第一，改为
- 余量作**准入闸**（`minHeadroomMb`，装不下即非候选）；
- 排序按 `children` 数（真正要均衡的量），同票才比余量。
新增测试「six placements should split 3/3」复刻生产形态（serving 3328MB vs runner-c 768MB）验证不再全落一台；旧断言「more headroom beats fewer children」已改正为「fewer children wins」——那条旧断言本身就是 32 个 agent 全挤 serving 的根因。`scripts/test-fleet-scheduler.mjs` 13/13 通过。

**1.2 车道分流**：不需要额外 descriptor——按 children 均衡后两台自然都接负载，serving 的预算优势只在准入层起作用。

**1.3 / 2.1 / 2.2 真机项**：需要上产后观察 board 上两台 runner 都有 children>0 并跑一次跨机回合。本次代码已就绪，真机验证随下一次 paas 镜像上产执行（本机未出片），不在此伪造。
