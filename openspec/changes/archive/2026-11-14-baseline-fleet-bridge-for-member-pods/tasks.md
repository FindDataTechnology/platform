# Tasks — baseline-fleet-bridge-for-member-pods

## 1. 现状确认（先量后改）

- [x] 1.1 量清两条车道当前可用集合：`cell` 取成员 preset 的 `mcp.patch.yml`，`worker` 取 `/data/packs-*/profiles/platform/mcp.patch.yml`，逐项对比
- [x] 1.2 复核 4 票「只读工具不可调用」分别落在哪条车道、缺的是哪一台（`fleet` 还是 `fleet-architect`）
- [x] 1.3 确认延续语义：公开面 `isPublicFace` 对 `fleet-architect` 的判定（应裁掉）

## 2. 实现

- [x] 2.1 worker（agent-runner 侧）：**已拆出为独立 change `add-fleet-bridge-endpoint-for-agent-runner`**——实测该车道没有任何可达的舰队端点（卫星只监听环回、platform Service 只暴露 3100、网关注册表 20 台无 fleet 面且 POST 405），不是补一行能解决的；本 change 的范围收敛为 cell 车道
- [x] 2.2 cell：`dsh-profile.js` 聚焦 keep 集在成员分支补同一对（不复用全局 `PLATFORM_BASELINE_MCP`）
- [x] 2.3 收窄顺序：公开面 → 个人/运维显式停用 → 基线（不得把基线放到最外层）
- [x] 2.4 网关侧确认 `registryClient.mcpUrlFor` 对这两个名字可解析（否则行会被静默丢掉）。
      **判据不能用 HTTP 状态码**：2026-11-14 实测 `https://platform.finddatatech.cloud/<任意名字>/mcp`
      （含 `nosuchserver`）**一律 200**——边缘是 catch-all，200 既不表示端点存在也不表示鉴权通过。
      正确判据：带 runner 凭据 POST 一个 `initialize`，看是否返回 MCP 的 JSON-RPC 结果；
      并拿 `nosuchserver` 做对照（它必须给出非 MCP 的响应或错误）。

## 3. 守卫

- [x] 3.1 单测：未声明这两个服务器的 pack，成员回合仍拿到它们（两条车道各一例）
- [x] 3.2 单测：`publicFacing` 仍裁掉 `fleet-architect`；显式停用仍生效
      **这一条抓到了真分叉**：`isPublicFace` 的前缀规则（`"fleet"` 放行 `fleet-*`）
      原本把 `fleet-architect` 判成公开面，而本 change 的读面豁免会保住 insert 里
      已有的行 ⇒ 公开面岗位会连带拿到 `fleet_list`/`fleet_spec_read`/
      `fleet_turns_read`/`fleet_draft`/`fleet_apply`。已按 spec「公开面 SHALL 裁掉
      内部编排面」修谓词（`PUBLIC_FACE_INTERNAL` 显式拒绝；谓词导出以便行为断言）。
      红灯证据：修前 `assert.equal(isPublicFace("fleet-architect"), false)` 报
      `actual: true, expected: false`；修后 19/19（external-team）与 15/15（post-trim）绿。
      显式停用一半：`test-mcp-post-trim.mjs`「3.2 显式停用仍生效」＋既有
      `test-focus-overlay.mjs`「a personal disable still wins over the platform baseline」。
- [x] 3.3 证明能红：把播种撤掉 ⇒ 3.1 失败
- [x] 3.4 上下文预算：成员回合工具清单体积增量实测（目标 < 4KB）
      `fleet-architect` 共 5 个工具（`fleet_list`/`fleet_spec_read`/`fleet_draft`/
      `fleet_apply`/`fleet_turns_read`）；`TOOLS` 字面量源文本 **2489 B**（含注释与
      缩进，实际 JSON 更小，故为**上界**）；member patch 里该行 161 B。合计 < 4KB 目标成立。

## 4. 规格与实证

- [x] 4.1 `openspec validate baseline-fleet-bridge-for-member-pods --strict`
- [x] 4.2 （2026-11-19 实测：agent-fleet-report-lane strict 绿）归档并 validate 触及能力
- [x] 4.3 出片后实证（2026-11-14 10:20 CST 上产 `sha-b752feb`）：
      - 镜像内证据：`/app/lib/mcp-post-trim.js` 里 `fleet-architect` 命中 2 处（豁免在位），
        `healthz=200`，四份核心清单同片且 Ready=1。
      - 线上行为证据：按 mtime 排 member patch，**滚动(10:20)之后**重新合成的岗位都已带读面——
        `member-user-deputy-nxujtw`(10:20)/`member-mo-proposal`(10:27)/`member-mg-audit`(10:28)
        均 `arch=1`；而 `member-ma-bet`(10:12) 与 `member-hotel-watch-*`(00:03/22:15/01:26)
        是滚动前的旧文件（`arch=0`），其 pack「酒店行业监测团队」只声明 `fleet`、
        `publicFacing=false` ⇒ 下次重合成即从基础 insert 拿到 `fleet-architect`。
      - 判据选择说明：**没有**手写 member patch、也**没有**为验收强塞一轮模型回合——
        `memberPatchCache` 是进程内的，滚动后新进程首次合成自然用新代码，等真实回合即可。

## 5. 实测结论（2026-11-14，本轮量出来的）

- **cell 侧的精确成因**：成员私有 patch 会把基础合成裁到岗位面
  （`dsh-profile.js:1832` → `trimServersToFace`），而该函数只有 `fleet` 一条
  「平台义务」豁免、**没有 `fleet-architect`** ⇒ 报数能过、只读工具被裁。
  这就是 4 票「只能报不能读」的机制。已补同一条豁免（只保留 insert 里已有的行，
  从不新增 ⇒ 公开面收窄与显式停用仍优先），单测与红证见 `test-mcp-post-trim.mjs`
  的两条「义务豁免」用例。
- **worker 车道分两种实现，不能混为一谈**：
  1. **cell 内 worker pool**（`server/worker-slots.js`，`carrier_instance=worker-N`）：
     每个 worker 有成员私有 patch（`composeMemberMcpPatch` → `writeMemberMcpPatch`），
     基础合成来自 cell 的 `mcp.json`（含 fleet 与 fleet-architect）、卫星在
     `127.0.0.1:41335` 可达 —— **这条车道本次修复后即完整**。
  2. **agent-runner pod**（`agent-runner/*`）：MCP 行只取成员 `descriptor.mcpServers`
     并集，且**全集群没有可达的舰队 MCP 端点**——卫星 41335 只监听环回、platform
     Service 只暴露 3100、MCP 网关（`mcp.finddatatech.cloud`）`GET /api/servers`
     注册的 20 台全是数据面、没有 fleet 面，POST `/<name>/mcp` 一律 405。
     实测该 runner 上 49 个 home / 19 份 `mcp.patch.yml` / **0** 份含 fleet。
     ⇒ 任务 2.1 不是「补一行」，而是要先给 runner 一条可达且有身份的舰队端点
     （Service/端口 + 鉴权 + `X-Fleet-*`），或改为 runner 原生客户端；单独立项。
- **网关判据**：`platform.finddatatech.cloud` 是 catch-all（GET 任意路径 200），
  `mcp.finddatatech.cloud` 才是 MCP 网关（POST 405、注册表 20 台）。两者都不适合
  用状态码判断端点存在。
