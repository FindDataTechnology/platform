# Tasks — baseline-fleet-bridge-for-member-pods

## 1. 现状确认（先量后改）

- [ ] 1.1 量清两条车道当前可用集合：`cell` 取成员 preset 的 `mcp.patch.yml`，`worker` 取 `/data/packs-*/profiles/platform/mcp.patch.yml`，逐项对比
- [ ] 1.2 复核 4 票「只读工具不可调用」分别落在哪条车道、缺的是哪一台（`fleet` 还是 `fleet-architect`）
- [ ] 1.3 确认延续语义：公开面 `isPublicFace` 对 `fleet-architect` 的判定（应裁掉）

## 2. 实现

- [ ] 2.1 worker：`agent-runner/manager.js` 的 MCP 并集在成员回合播种 `fleet` + `fleet-architect`
- [ ] 2.2 cell：`dsh-profile.js` 聚焦 keep 集在成员分支补同一对（不复用全局 `PLATFORM_BASELINE_MCP`）
- [ ] 2.3 收窄顺序：公开面 → 个人/运维显式停用 → 基线（不得把基线放到最外层）
- [ ] 2.4 网关侧确认 `registryClient.mcpUrlFor` 对这两个名字可解析（否则行会被静默丢掉）。
      **判据不能用 HTTP 状态码**：2026-11-14 实测 `https://platform.finddatatech.cloud/<任意名字>/mcp`
      （含 `nosuchserver`）**一律 200**——边缘是 catch-all，200 既不表示端点存在也不表示鉴权通过。
      正确判据：带 runner 凭据 POST 一个 `initialize`，看是否返回 MCP 的 JSON-RPC 结果；
      并拿 `nosuchserver` 做对照（它必须给出非 MCP 的响应或错误）。

## 3. 守卫

- [ ] 3.1 单测：未声明这两个服务器的 pack，成员回合仍拿到它们（两条车道各一例）
- [ ] 3.2 单测：`publicFacing` 仍裁掉 `fleet-architect`；显式停用仍生效
- [ ] 3.3 证明能红：把播种撤掉 ⇒ 3.1 失败
- [ ] 3.4 上下文预算：成员回合工具清单体积增量实测（目标 < 4KB）

## 4. 规格与实证

- [ ] 4.1 `openspec validate baseline-fleet-bridge-for-member-pods --strict`
- [ ] 4.2 归档并 validate 触及能力
- [ ] 4.3 出片后实证：取一个原先缺桥的 pack 岗位跑一轮，`fleet_list` 有返回、`report_status` 成功；两条车道各验一次
