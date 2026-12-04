# Tasks

## 1. 降级不选死机

- [ ] 1.1 `gateway/packs.js:2394-2399`：legacy 降级选行改为按 board 健康序（首行须存活、有 URL 可达），board 不可达时回退 env 缺省目录而非 `fleetRows[0]`。验证：构造「首行 0/0」的表，降级不选它。
- [ ] 1.2 `AGENT_RUNNER_ROWS` 删掉已退役的 runner-b 行（或换成当前存活 runner），并核 runner-c/serving 的 baseUrl/端口与实况一致。验证：表内每行 `kubectl get deploy` 均非 0/0。
- [ ] 1.3 负例单测：表首行不可达 → 选址跳过它，不产出指向死机的注册条目。

## 2. 验收

- [ ] 2.1 真机：board 不可达时部署一个新 agent，落在存活 runner（runner-c 或 runner-serving），agent 真可达。
- [ ] 2.2 表与实际 runner 一一对应。附证据。
