# Design

## Context

见 proposal「Why」。现状约束：
- 展示由两处消费同一批组件：壹座 `web/src/components/packs/*` 与谦面 `facet/web/src/*`。规格书 `AgentSpecSheet` 是共享契约；卡片与详情在两面一致渲染。
- manifest 已有作者声明的 `outcomes`（`{title,detail}`，`pack-display-format` 已校验、按 locale 投影、已有降级链），当前被当作「你会得到」的一行摘要。
- 实绩数据分散在运行时：`agent-fleet-report-lane` 的 `report_status` latest + 时间线、`agent-fleet-runs` 的回合链、`pack-usage-telemetry` 的用量行、`run-card` 的 `evidence-bundle`（确定性判定）。`lib/pack-pillars.js` 已有 declared/effective/executed 的推导纪律。
- 硬约束：展示文案不得手写「做过 X」；未知不得记作零；埋点必须对真实数据可触发。

## Goals / Non-Goals

**Goals**
- 让卡片与详情先答「它能做什么、真做成过什么」，再答「它声明了什么」。
- 把运行时实绩按可信分级投影到展示面，缺省诚实为空。
- 模板与运行实例在展示层严格分离。

**Non-Goals**
- 不改任何运行时契约（packId、技能名、`registryName`、工具面、组闸、计费键）。
- 不新增 manifest 字段；不改 `pack-display-format` 的字段形状。
- 不新建第二个实绩记录源；只读既有读数。

## Decisions

### D1 能力复用 `outcomes`，不新增字段
能力句 = `outcomes.title`（动词化呈现），产出 = `outcomes.detail`。
- **Why**：`outcomes` 已是作者声明、已过校验、已做 locale 投影、已有降级链与卡片 clamp 行；新增 `abilities[]` 会制造第二份「作者对能力的声明」，与 `outcomes` 语义重叠，逼迫存量作者迁移。
- **Alt rejected**：新增顶层 `abilities` 字段——重复声明面，且 `pack-display-format` 的「不写就逐字节不变」纪律要求任何新字段都要完整降级链，成本高于收益。

### D2 实绩读面用单个服务端投影，客户端只渲染
新增一个 `deeds` 投影（服务端纯模块 + 一个读端点），输入为 pack/team 标识，输出按三路可信分级的有序实绩数组，每条含 `{kind, level, at, source, value, attribution?}`；客户端 `DeedsSection` 只渲染、不自行取数。
- **Why**：三路来源的取舍与白名单必须在服务端一处决定（尤其匿名公开安全投影），客户端各取各的会分叉；与 `capability-layer`「服务端推导、客户端一种渲染」的既有纪律一致。
- **Alt rejected**：客户端并行读三个端点——白名单、归属、降级逻辑会散在两处，且匿名面无法保证不泄漏。

### D3 三路可信分级与独立降级
优先级：确定性验证（`run-card` 判定 pass/fail）> 团队报数（`report_status` latest + 时间线）> 使用聚合（公开安全窗口内计数）。
- 每路独立 try；任一路失败只丢这一路，`unknown` 不呈现为通过。
- 使用聚合只有存在公开安全投影时才进入（用量端点当前是 ops-gated / owner-scoped，匿名面默认不带）。
- 三路全空 → `deeds=[]`，客户端渲染「尚无实测记录」。

### D4 模板 vs 运行实例由服务端判定并随投影返回
投影携带 `mode: "template" | "instance"` 与 `instanceId?`。模板 `deeds=[]`；实绩只挂在实例上并带实例标识。
- **Why**：模板是声明、实例是既成事实，混用即虚假宣传；判定在服务端可用「是否存在运行中的舰队」这一真值，客户端拿不到。

### D5 卡片槽位：能力升主位，计数降次级
五槽位改为 身份 / 能力 / 承诺 / 实绩徽标 / 边界；技能/角色/工具计数移到次级「构成」行（保留原 `pack-signals-*` 测试锚点，新增能力与实绩锚点）。
- **Why**：保留锚点可让既有 e2e 不回退；视觉权重调整不需要新文档结构。
- **Alt rejected**：删除计数——它们是次要但真实的构成信息，删掉会让「这个包到底多重」无处可查。

### D6 详情七段顺序重排，规格书可折叠
顺序：承诺与能力 → 实绩 → 三步上手 → 示例 → 构成（规格书，折叠）→ 边界 → 版本。章节导航锚点与渲染段落仍一一对应（沿用 `sectionsFor` 的派生判据，新增 `deeds` 与把 `roles/skills/mcp` 归入可折叠「构成」组）。
- **Why**：规格书仍是「逐项细看」的唯一去处，删除是删能力；折叠保证能力/实绩先于声明。
- **风险**：锚点集中在折叠容器内时 IntersectionObserver 高亮会漂——沿用现有的「点击后短暂抑制观察器」手法，折叠展开后重算。

## Risks / Trade-offs

- **bench 一路依赖在途 `add-pack-bench-ability`** → 未落地时该路返回空，实绩段自动降级到团队报数/用量；不阻塞本期。
- **用量聚合匿名不可读** → 匿名市场实绩可能只剩「无记录」；这是诚实结果，不是缺陷；登录后的实例面才显示用量。
- **卡片新增实绩徽标可能增加高度** → 徽标与承诺同行或固定槽位，clamp 保证等高（沿用 outcomeLine 的 clamp 纪律）。
- **e2e 锚点回退** → 保留所有既有 `data-testid`，只新增；`pack-signals-*` 仍渲染（次级行）。
- **折叠规格书影响可达性** → 用 `<details>`/带 aria-expanded 的按钮，键盘可达；缺数据段落整段省略的纪律不变。

## Migration Plan

- 纯展示 + 新增只读端点，无数据迁移。
- 发布顺序：先上服务端 `deeds` 投影（对无数据 pack 返回空数组），再上客户端组件；缺端点时客户端按「无实绩」降级，不会炸。
- 回滚：客户端组件回到旧渲染即可；服务端端点留着无副作用。

## Open Questions

- 使用聚合的「公开安全投影」具体字段（是否只暴露 `recentUsers>0` 布尔、还是 `turns`）留到实现时按隐私门确定；不影响规格与任务拆分。
