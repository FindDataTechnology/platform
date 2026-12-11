# Spec Delta

## Purpose

定义 fd-mcp-registry 退役的常设契约：能力面台账必须逐项列全且与实测事实对齐；退役顺序由消费方引用数与活体流量决定；任何一面只有在等价物验收（或零使用证明）、消费方清零、连续零流量、数据导出、回滚预案与能力面不减证据六项齐备后才允许退役；底座拆除以全部能力面退役或迁移到插件等价物为前提。

## ADDED Requirements

### Requirement: 退役台账逐项列全

退役台账 SHALL 覆盖 fd-mcp-registry 的全部能力面，至少含 audit-ledger、目录读面（agents/skills/packs/virtual-servers）、a2a-discovery、quota（管理面与执行面分开）、egress-auth、mcp-gateway 六项。每项 MUST 记录观测窗活体计数、消费方引用数与位置、插件等价物或零使用证明、当前状态、退役顺位。台账缺任一面时，该面的退役决定 MUST 被拒绝。

#### Scenario: 六面齐备

- **WHEN** 校验器读取退役台账
- **THEN** 六项各有一行且五个字段均非空；缺一行即报错并点名缺失面

#### Scenario: 缺面退役被拒

- **WHEN** 退役提案引用一个不在台账中的能力面
- **THEN** 校验以非零退出，输出 `face not in ledger` 并点名该面

### Requirement: 事实与判读分离且可复跑

侦察记录 SHALL 把实测事实与判读分开。每条事实 MUST 带取证命令、观测窗口与采集时间；每条判读 MUST 引用其所依据的事实标识。超过 7 天的事实 MUST 重测后才能用于退役决定。判读 MUST NOT 修改或覆盖原始事实记录。

#### Scenario: 事实缺取证信息

- **WHEN** 一条事实没有取证命令或采集时间
- **THEN** 校验失败并点名该事实条目，不得进入退役决定

#### Scenario: 过期事实触发重测

- **WHEN** 退役决定引用的事实采集时间超过 7 天
- **THEN** 校验要求重测；重测完成前该决定不得通过

### Requirement: 退役顺序由消费方与活体流量决定

退役顺序 SHALL 按「等价物成熟度 → 真实使用证据 → 消费方规模」排序。已有等价物且对拍通过的目录读面 MUST 先于其它待退役面；mcp-gateway MUST 最后退役，且在其消费方引用数清零前 MUST NOT 进入退役。任一面提前退役 MUST 附消费方清零与连续零流量的证据。

#### Scenario: mcp-gateway 不得先行

- **WHEN** 退役计划把 mcp-gateway 排在仍有消费方引用的面之前
- **THEN** 校验失败并列出未迁移的消费方

#### Scenario: 目录读面先行

- **WHEN** 目录读面的本地等价物对拍通过且消费方迁移完成
- **THEN** 它是台账中顺位最前的待退役面

### Requirement: 六项退役闸门

一个能力面 SHALL 仅在以下六项全部满足后退役：（1）插件等价物已安装且验收通过，或零使用证明已归档；（2）该面消费方引用扫描为 0；（3）连续 7 天非探针调用为 0；（4）该面数据导出与恢复演练完成；（5）回滚镜像与步骤已记录；（6）能力面不减的验收探针通过。任一项缺失 MUST 拒绝退役。

#### Scenario: 六项齐备才放行

- **WHEN** 六项证据齐备
- **THEN** 该面状态可置为 `retired`

#### Scenario: 缺一项即拒

- **WHEN** 消费方扫描仍为 31，或连续零流量不足 7 天
- **THEN** 退役被拒并点名缺失项

### Requirement: 零使用判定须排除内部定时与 inline 执行面

24 小时零活体调用 MUST NOT 单独作为「无人使用」的证据。零使用判定 MUST 同时满足：内部定时任务与 worker 清单审计无该面调用；连续 7 天非探针调用为 0；消费方扫描为 0。对 quota 这类存在 inline 执行路径的面，MUST 把执行面与查询/管理 API 分开判定：查询/管理 API 可零使用移除；执行面 MUST 在其宿主（auth-server 或 mcp-gateway）退役前迁移到等价插件，或证明零使用，MUST NOT 随宿主消失。

#### Scenario: 24h 零不判死

- **WHEN** quota 管理面 24h 计数为 0，但内部定时或 inline 执行面尚未审计
- **THEN** 其状态保持「待判定」，不得进入退役

#### Scenario: 三证齐备按零使用移除

- **WHEN** 内部定时无调用、连续 7 天零调用、消费方为 0
- **THEN** 记为零使用移除，能力面不减证据为该三项记录

### Requirement: audit-ledger 形态试点不等于调用审计等价物

audit-ledger 插件 SHALL NOT 被计为 registry 调用审计面的已完成等价物，除非其验收覆盖 registry `registry/audit/` 的 MCP 调用审计主体。仅记录 facet 插件宿主装/卸/启停事件的插件只算形态试点；MCP 调用审计的等价物 MUST 随 mcp-gateway 插件交付，或在 audit-ledger 中显式扩展覆盖。

#### Scenario: 形态试点不计完成面

- **WHEN** 台账把 audit-ledger 标为 `retired` 或「已完成」
- **THEN** 校验失败并指出其主体是插件宿主事件而非 MCP 调用审计

#### Scenario: 调用审计随网关交付

- **WHEN** mcp-gateway 进入退役闸门
- **THEN** 其等价物验收包含 MCP 调用审计证据，否则该项不通过

### Requirement: 底座拆除以全部能力面退役为前提

auth-server、mongodb 与九件套 compose SHALL 仅在全部能力面退役或迁移到插件等价物后拆除。拆除前 MUST 完成 mongodb 数据导出与恢复演练，并记录回滚锚（镜像 tag 与 compose/GitOps 版本）。cheap-1 遗留 compose 栈若无公网流量且其 Mongo 被证明非权威，可独立于 k8s 活栈先行处置，但 MUST NOT 先于数据导出。

#### Scenario: 面未退完不拆底座

- **WHEN** 仍有任一面处于 `active` 或 `pending` 状态
- **THEN** 底座拆除被拒

#### Scenario: 数据导出先行

- **WHEN** 触发底座拆除
- **THEN** 存在 mongodb 导出文件、校验和与一次恢复演练记录，否则拒绝
