# Proposal: scope-fleet-reads-to-owner

舰队读面的一切集合按调用者身份解析出的 owner 收窄（凭据列表、聚合、
就绪检查），并由「两个 owner 交叉」的测试钉住，而不是依赖
「hosted cell 是单 owner」的部署假设。

数据面已落（`gitee/main`）：`fleets-db.js listFleetCredentials({ ownerEmail })`
JOIN `fleets` 按 owner 小写化收窄；`routes/fleets.js` 读面以
`owned.user.email` 收窄。本 change 补规范 delta + 交叉测试。

## What Changes

- `fleet-scoped-credentials`：按 fleet 维度返回集合的读面只回调用者名下
  舰队的数据；路径鉴权不等于数据授权；跨 owner 交叉测试必须存在。
- `fleet-owner-surface`：总览坞按舰队维度取集合的读数只呈现调用者 owner
  名下舰队；无 fleetId 的聚合不跨 owner，路径鉴权不替代数据授权。