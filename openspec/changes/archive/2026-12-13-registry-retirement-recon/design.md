# Design

## Context

事实基线（全部引自 `notes/recon-facts-2026-12-11.md`，本设计不改该文件、不把判读写成事实）：

| id | 事实 | 出处 |
|---|---|---|
| F1 | 存活面：registry-c7fcf45c6 / auth-server / mcpgw / mongodb 四 pod Running；公网 `/health` 200 | notes:6-9 |
| F2 | 24h 流量：`POST /mcp` 3306、health 37、egress-token 20、virtual-servers 16、agents 13、cell mcp 6、skills 2、packs intro 2、quota/budget/usage/billing 0、a2a 62 行空转 | notes:11-24 |
| F3 | 消费方：31 个 fd-prod 部署引 `mcp.finddatatech.cloud`（26 个 URL 直引、fd-wire-cell 三 cell、jwks、business-mcp、api 总面）；facet `REGISTRY_URL`；agent-runner-serving；mcp.json 1 个 `credentialRef: "registry"`；萬星 token；fd-wire 6 个 line-token | notes:26-34 |
| F4 | registry 源码 30+ 路由模块（agent 113KB / egress_auth 76KB / federation 53KB / config 56KB）；mongodb 唯一状态库；九件套 compose = ADR-0007 要拆的中心化 | notes:34 |
| F5 | 判读素材：mcp-gateway 最重；egress-auth 调用方在 registry 进程内；quota 24h 零但内部定时未知；a2a 空转；目录读面已有本地等价物 | notes:36-44 |
| F6 | audit-ledger 已归档，但其主体是 facet 插件宿主的装/卸/启停事件，不是 registry 的 MCP 调用审计 | `openspec/specs/audit-ledger-plugin/spec.md`；`packs/audit-ledger/facet-plugin/index.mjs` 头注释 |
| F7 | 目录读面本地等价物已落：mcp-local/proxy-local（local-plugin-set）；decouple 的远程条目字段对拍 3/3、54/54 | `openspec/changes/local-plugin-set/tasks.md` §1-2；`openspec/changes/archive/2026-12-11-decouple-local-from-registry/tasks.md` 2.2 |
| F8 | quota 执行面在 auth-server `/validate` inline（`FD_WIRE_QUOTA_GATE` / `FD_WIRE_QUOTA_SERVERS`），与 quota 管理/查询 API 是两条面 | `docs/registry-maintenance.md:27`、`:147-160` |
| F9 | 生产 registry 是 cheap-8 k8s 栈；cheap-1 compose 栈已无公网流量，「退役另案」 | `docs/registry-maintenance.md:1830` |

约束：

- finddata 工作区 ADR-0007 D4（`docs/adr/0007-single-core-plugin-set.md`，由 `product-blueprints/facet-core.yaml:2` 引用；**不是**本仓 `docs/adr/0007-dsh-follower-strategy-*.md`）：mcp-gateway、egress-auth、audit-ledger、quota、a2a-discovery 五项逐个插件化，最后一个就位后退役，对既有客户走协议兼容迁移。
- 蓝图 O4（`product-blueprints/facet-core.yaml:29-30`）：每项能力有插件等价物，退役不减能力面。
- 双栈现实（F9）：k8s 活栈的面退役与 cheap-1 遗留 compose 的拆除是两条轨道，不能混为一谈。

## Goals / Non-Goals

**Goals**

- 六面台账：每面的活体计数、消费方、等价物形态、状态、退役顺位有单一事实源。
- 顺序与闸门：把「先退谁、什么条件才准退」写成可校验的规则，而不是口头判断。
- 五个未知清零：egress-auth 触发者、quota 内部定时与 inline 执行面、a2a 零 peer 是否配置事故、目录读面全部消费方、registry 令牌/credentialRef 消费方归属。

**Non-Goals**

- 不实现插件、不改部署/配置、不迁移流量、不删除数据、不修改 `notes/`。
- 不把 cheap-1 compose 的拆除与 k8s 活栈的面退役合并成一次动作。
- 不把「24h 零调用」当作零使用的充分证据。

## Decisions

### D1 事实与判读分离，事实只认带取证信息的记录

**选择**：本设计的 F1-F9 只抄 `notes/recon-facts-2026-12-11.md` 与仓内既有文档的事实；D2-D5 的面级排序与判定逐条引用 F id，D6-D7 的闸门与迁移规则引用其依据的 F id。新测量写入新的带日期 notes 文件，**不修改** `recon-facts-2026-12-11.md`。事实超过 7 天须重测后才能用于退役决定。

**理由**：notes 是「b5 的核实料」，其价值在于可追溯；判读如果混进事实表，下一次退役决定就无法分辨哪些数字是测出来的、哪些是人推的。被否的备选：把 24h 表当永久基线——流量会变，且 24h 对低频面（quota/a2a）本来就不够。

### D2 六面台账与退役顺位

| 顺位 | 面 | 24h 活体（F2） | 消费方（F3） | 等价物 / 证明 | 状态 / 判定 |
|---|---|---|---|---|---|
| 试点 | audit-ledger | — | facet 插件宿主 | 插件形已落；registry 调用审计未等价（F6） | **不计已完成面**；调用审计随 mcp-gateway 交付 |
| 1 | 目录读面 | agents 13 + skills 2 + virtual-servers 16 + packs intro 2 = 33 | facet registry-bridge；agent-runner 待扫 | mcp-local + market-catalog；字段对拍 54/54（F7） | 可最先退役；先切消费方 |
| 2 | a2a-discovery | 62 行空转日志，0 peer / 0 location block | 无外部 peer | 零使用证明（负等价） | 零使用移除；先复核配置 |
| 3 | quota 管理面 | 0 | 待扫 | 零使用证明待定；执行面 inline 活体（F8） | 管理 API 可零使用移除；执行面必须先迁移到等价插件或证明零使用，不得随宿主消失 |
| 4 | egress-auth | 20 | registry 进程内（F5） | 定位后决定插件或零使用 | 先定位触发者 |
| 5 | mcp-gateway | 3306 | 31 部署 + 3 cell 路由 + jwks + business-mcp；萬星 token、6 line-token、1 credentialRef（F3） | 须建 gateway 插件，含 MCP 调用审计与 `/validate` 依赖收口 | 最后；协议兼容迁移 |

**理由**：台账不是「D4 五项」的复写，而是把 registry 实际暴露的面按可退役性重排。audit-ledger 单列为试点行，是因为它最容易被误读成「已完成 1/5」；F6 证明它只完成了插件形态。被否的备选：把 audit-ledger 记为 rank 0 已完成——会让调用审计面在 mcp-gateway 退役时无声消失。

### D3 顺序判据：等价物成熟度 → 真实使用证据 → 消费方规模

**选择**：有等价物且对拍通过的先退；零真实使用且有三证的排后；调用方未知的挂起；消费方最多、流量最大的最后。因此目录读面第一、a2a 第二、quota 管理面第三、egress-auth 第四、mcp-gateway 最后。

**理由**：退役的代价主要由「还有谁在用」决定，不是由代码量决定。按 D4 列表顺序（mcp-gateway 第一）会把 3306 次/24h 与 31 个部署放在最前面，等于拿最大客户面做试验；按「24h 零就先退 quota」则会被 F8 的 inline 执行面打脸。notes 判「quota 退役优先级可最低」（F5）指的是业务紧迫性；在顺序上它排第三，是因为它是零调用面，适合在 egress/gateway 之前先做零使用判定——两者不矛盾。被否的备选：按模块代码大小排序（egress_auth 76KB 很大，但只有 20 次内部调用，不是最重）。

### D4 零使用判定：三证齐备，且区分 inline 执行面

**选择**：24h 零活体**不**单独作为无人使用证据。零使用须同时满足：① registry 内部定时任务与 worker 清单审计无该面调用；② 连续 7 天非探针调用为 0；③ 消费方扫描为 0。对 quota 这类存在 inline 执行路径的面，必须把「执行面」与「查询/管理 API」分开：管理 API 可零使用移除，执行面必须在其宿主（auth-server/mcp-gateway）退役前迁移到等价插件或证明零使用，不得随宿主消失。a2a 另加配置与入向引用复核，排除「配置事故导致的 0 peer」。

**理由**：notes 自己写明 quota「是否内部定时未知」（F5）；F8 又证明 quota 执行在 `/validate` 里 inline。把两者混成「quota 面 0 调用 → 可先退」会直接删掉一条活体准入控制。被否的备选：只问「24h 有没有请求」——对低频管理与定时面天然失真。

### D5 等价物三形态：插件、负等价、形已落待核

**选择**：

- **插件**：mcp-gateway（含调用审计与 `/validate` 鉴权依赖收口）、egress-auth（若定位为活体调用）、quota 执行面（在 auth-server 退役前必须有等价物接住，或证明零使用）。
- **负等价（零使用证明）**：a2a-discovery；quota 管理 API（三证齐备后）。
- **形已落、等价待核**：audit-ledger（F6）——只算插件形态试点，不计已完成面；调用审计要么扩展它覆盖 MCP 调用，要么随 gateway 插件交付。

**理由**：O4 的意图是「退役不减能力面」，不是「给每个死面建一个空插件」。给 a2a 建一个 0 peer 的插件只会增加攻击面与维护量；反之，把 audit-ledger 直接计为完成则是把「形态」冒充「等价」。被否的备选：按字面给五项各建一个插件——a2a/quota 管理面会变成永不执行的空壳。

### D6 六项退役闸门

**选择**：一个面仅在六项全过才可置 `retired`：

1. 插件等价物已安装且验收通过，或零使用证明已归档；
2. 该面消费方引用扫描为 0（configmap/deploy/secret 重扫）；
3. 连续 7 天非探针调用为 0（health 探针不计）；
4. 该面数据导出与恢复演练完成（mongodb 集合 dump + 校验和 + 一次 restore）；
5. 回滚镜像 tag 与 compose/GitOps 回滚步骤已记录；
6. 能力面不减的验收探针通过（插件路径或零使用证明）。

**理由**：每一项都对应一种真实事故形态：等价物没验收就退=能力丢失；消费方没清零=调用方 502；7 天没满=低频面误杀；没导出=数据不可回；没回滚=事故无法止损；没能力面证据=「退了但客户不能用」。被否的备选：只以「插件已安装」为闸——audit-ledger 正是反例（装了，但主体不对，F6）。

### D7 底座最后拆，双栈分轨

**选择**：auth-server、mongodb、九件套 compose 只在全部能力面退役或迁移到插件等价物后拆除；拆除前必须完成 mongodb 导出、校验和、恢复演练与回滚锚记录。auth-server 承载 `/validate`、egress PAT 注入与 quota 执行；拆它之前，这些执行面必须有插件等价物接住（或零使用证明），否则不得拆。cheap-1 遗留 compose 栈（F9）无公网流量，可在其 Mongo 被证明非权威后独立先行处置，但**仍须先导出**，不能先删。

**理由**：auth-server 承载 `/validate`、JWT、egress PAT 注入与 wire 双 patch（`docs/registry-maintenance.md:27`，F8），它是 egress-auth/quota 执行面的宿主；mongodb 是唯一状态库。先拆底座会让剩下各面失去宿主与状态。cheap-1 compose 与 k8s 活栈是两套数据与流量，合并处置会把「拆一个死栈」变成「动一次活栈」（F9）。被否的备选：九件套一次性整体下线——无法回滚，且 cheap-1 的 Mongo 可能仍是旧数据的唯一副本。

## Risks / Trade-offs

- **24h 快照代表性不足** → 7 天连续零 + 内部定时/inline 审计；过期事实重测。
- **egress-auth 调用方未知** → 先做 2.1 定位；未定位前不进入插件实现。
- **mcp-gateway 31 个消费方** → 按面分类 + 每个部署有 owner 与迁移方式；协议兼容迁移；清单未齐不启动插件。
- **a2a 零 peer 可能是配置事故** → 配置快照 + 入向引用 + 7 天日志复核。
- **audit-ledger 被误计为完成面** → 台账标「形已落、等价待核」；spec 钉住主体差异。
- **目录读面对拍只覆盖 3 条远程条目** → cutover 前做全量目录对拍，不只信 54/54 的抽样。
- **cheap-1 compose 的 Mongo 可能是旧数据唯一副本** → 先 dump + 校验和 + restore 演练，再处置。

## Migration Plan

1. **Phase 0（本 change）**：台账 + 校验器 + 事实补证 + 五个未知清零（U1-U5）。
2. **Phase 1 目录读面**：消费方迁移 → 全量对拍 → 退役。
3. **Phase 2 a2a**：配置/入向复核 → 7 天零 peer → 零使用移除。
4. **Phase 3 quota 管理面**：内部定时/inline 审计 → 三证齐备 → 管理 API 零使用移除；执行面随 auth-server 的等价物迁移或做零使用判定。
5. **Phase 4 egress-auth**：触发者定位 → 插件或零使用判定。
6. **Phase 5 mcp-gateway**：插件（含 MCP 调用审计）+ 31 个消费方迁移 + 协议兼容 → 退役。
7. **Phase 6 底座**：auth-server/mongodb/九件套拆除；cheap-1 compose 独立先行但先导出。

回滚：每阶段保留前一个镜像 tag 与 GitOps/compose 版本；mongodb 用 Phase 0/6 的 dump 恢复；协议兼容迁移保留旧 URL 一个观察窗。

## 待清零未知（进入退役决定前必须回答）

- **U1** egress-token 20 次/24h 的触发者（内部定时 / 启动探针 / 外部调用）→ 决定 egress-auth 是插件还是零使用。
- **U2** quota 管理 API 是否有内部定时；`FD_WIRE_QUOTA_GATE` / `FD_WIRE_QUOTA_SERVERS` 在哪些 wire server 上开启 → 决定管理面零使用与执行面归属。
- **U3** a2a 是否曾有外部 peer 配置 → 决定零使用移除是否成立。
- **U4** 目录读面的全部消费方（facet / agent-runner / 其他）→ 决定 Phase 1 的迁移清单。
- **U5** registry 令牌与凭据消费方（萬星 `AGENT_SERVING_REGISTRY_TOKEN`、6 个 `fd-*-line-token`、mcp.json 的 `credentialRef: "registry"`）分别命中哪条 API → 决定 auth-server/gateway 的迁移面。

这五项是 tasks 2.1-2.5 的对象；它们不改变 spec 的闸门形状，只改变台账里的状态与顺位。
