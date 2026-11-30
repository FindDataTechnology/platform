# Design

## Context

见 proposal.md「Why」。约束来自现有实现：

- `lib/pack-manifest.js` 是发布与安装共用的唯一校验器；`memory` 的校验拆在纯模块 `lib/pack-memory.js`，两侧共用。
- `pack-store.js::installPack` 逐条物化并产出 `report`（skills/mcpServers/agents/bots），失败不整体回滚；`fleet` 不在 install 内，走 `POST /api/fleets/from-template`。
- `server/fleet-provisioner.js` 在建队时把 pack 的 memory `process` 轴落成 policy（`landPackMemoryPolicy`），degrade-open。
- `fleet_credentials` 已确立「凭据按舰队行存、缺失即缺席、绝不回落进程级值」。
- `lib/capability-layer.js` 与 `lib/pack-pillars.js` 是市场/控制台/机器面的唯一推导来源。

## Goals / Non-Goals

**Goals:**

- `bench` 成为与 `memory` 同级的声明，校验一份实现、两侧共用。
- use/fork 在安装与建队落地；share 走发布，不新增分发面。
- 客户存储绑定与四态报告；无回落。
- 能力面按三轴与执行状态呈现。

**Non-Goals:**

- 不在 paas 实现信封的 digest 或格式（调用 root 契约/kernel）。
- 不让 pack 携带地址、凭据或 DSN。
- 不在本变更内实现知验台的导入端点（属于 law-bench change）。

## Decisions

### D1 新纯模块 `lib/pack-bench.js`

- 决策：`bench` 的闭集、模式一致性、地址先于枚举、source pin 全放在纯模块；`pack-manifest.js` 只调用。
- 理由：照 `pack-memory.js` 的先例，发布端与安装端不可能各说各话；纯模块可被网关进程直接导入。
- 备选：写进 `pack-manifest.js` 内联——被否，该文件已 2400+ 行，且发布端只需要纯规则。

### D2 use 在安装，fork 在安装/建队，share 在发布

- 决策：`use` 只做「来源可达 + 绑定」；`fork` 需要客户存储绑定并调用知验台导入端点；`share` 不是安装动作，由发布路径处理。
- 理由：安装不应产生跨产品写；分享是版本发布，已有版本不可变与可见性。
- 备选：安装时自动 fork——被否，违背「安装不自动执行」的既有纪律（fleet 出生即 paused 同理）。

### D3 客户存储绑定是独立的按行配置

- 决策：新增 `bench_stores`（按 cell 或按客户一行），字段 `{adapter_system, base_url, token_env_ref, conformance_status}`；token 只存 env 变量名，读面不存明文。托管部署每用户一个 cell、没有统一的库，因此另允许部署级 env 绑定（`BENCH_STORE_URL` + `BENCH_STORE_TOKEN` + `BENCH_STORE_HOME`，默认 platform）；两者按 home 匹配，**不会**把 customer 声明回落到 platform。
- 理由：`fleet_credentials` 的同一模型；按行而非进程级，避免两支舰队/两个客户互串。
- 备选：env 单值——被否，正是 `fleet_credentials` 修掉的坑。

### D3b fork 用两个 store：来源 store 与目标 store

- 决策：`fork` 从来源层级的 store 读取信封（official/pack → platform store），写入声明里的 store（通常 customer）。
- 理由：把两个 store 合成一个，会让 fork 在客户的库里寻找从未到过的官方模板。
- 备选：只允许同 store 复制——被否，那正好排除了「官方模板 → 客户自有库」这个主场景。

### D4 bench 条目失败不拖垮整包，但永不冒充成功

- 决策：`installPack` 在既有物化之后处理 bench，失败只写报告状态；`awaiting-store-binding` 是一等状态。
- 理由：与 MCP `awaiting-local-binding`、bot `awaitingCredential` 同语言；静默成功是这类集成的头号缺陷。

### D5 能力面加 kind + 支柱，不新造展示层

- 决策：`capability-layer` 增加 `bench` kind；`pack-pillars` 增加 bench 支柱；市场详情/团队控制台/机器面共用。
- 理由：三面各推一遍必漂移，这是 `pillar-surfaces` 模块存在的理由。
- 备选：只在市场详情页手写一段——被否，机器面与控制台会缺。

### D6 share 复用 pack 发版，信封内联

- 决策：`share` 把选中的资产信封内联进 pack 版本；安装该 pack 时把信封导入声明的存储。`asset_classes` 决定哪些类随包走，未选中的类连信封都不允许出现（validator 拒绝）。
- 理由：pack 已有不可变版本、可见性与分发；信封内联让敏感类不选即不离开作者存储，也让跨客户分享无需共享宿主。
- 备选：只引用不内联——被否，跨客户没有共享宿主；另建「知验台模板市场」——被否，两套分发与两套权限是长期债。

## Risks / Trade-offs

- [并行会话改 pack 校验器] → 已对齐当前工作树；提交前再 `git status` 分批。
- [建队自动注册舰队身份] → 不做。知验台自己的 `scripts/register_fleet.py` 明文写「nothing here registers automatically」：把「见过的一个字符串」变成「身份」需要人确认。本版只暴露同一闭集状态，消费者登记仍是运营动作。
- [客户存储不可达导致建队卡住] → bench 落地 degrade-open，报告 `unreachable`，不阻塞舰队创建。
- [版本不可变与 fork 迭代冲突] → fork 的迭代发生在客户存储内；pack 只是声明与绑定，不随客户编辑重发。
- [能力面显示泄露客户信息] → 读面只显示 store 指纹与状态，不显示 DSN、客户资产内容。
- [未执行说成生效] → executed 由消费者测量得出，不按声明推断。

## Migration Plan

1. 先落纯模块与校验器接入，所有既有 manifest 行为不变（未声明即等价）。
2. 落 `bench_stores` 与四态读面（默认无绑定）。
3. `use` 上线（纯读）。
4. 知验台导入端点可用后上 `fork`。
5. 最后接 `share` 到发布路径与能力面。
6. 回滚：移出 `bench` 声明即回到旧行为；`bench_stores` 行保留不影响其它能力。
