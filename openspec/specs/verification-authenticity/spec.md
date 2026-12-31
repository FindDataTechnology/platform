# verification-authenticity Specification

## Purpose
TBD - created by archiving change harden-coding-infrastructure. Update Purpose after archive.

## Requirements

### Requirement: Cross-boundary assembly is verified by a real path, not mock-only

改动的验证 SHALL 按改动面判定是否"必须真跑"。跨边界装配逻辑——描述符组合（descriptor compose）、服务启动/生命周期、协议适配、真实数据落盘（读写真实文件系统/数据库/进程）——的验证 MUST 至少含一条**真跑路径**：真进程、真盘、真 IO、真网络（loopback），MUST NOT 仅以「构造输入 payload + 断言输出对象」的 mock 测试为唯一证据。

判据：若被验证的逻辑**消费的是某个上游真实产出的形状**，则测试 MUST 走真实上游至少一次，证明"形状真的对得上"，而非测试自己把形状写死。

理由：`composeDescriptor` 真实丢弃了 `workspace.shared` 字段（下游永远收不到），而所有模拟 payload 的单测全绿——直到改用真 `ChildManager` + 真磁盘才暴露。mock-only 证据养了假绿。

#### Scenario: 装配逻辑必须穿过真实上游

- **WHEN** 一个改动跨越"产形状的边界"（如 descriptor 组合 + 消费它的 runner）
- **THEN** 验证含一条真跑路径（真 spawn / 真盘），断言下游拿到的是真实上游形状，不是测试自造的形状

#### Scenario: 模拟测试骗不过真形状

- **WHEN** 上游真实实现丢弃/改名了某字段而测试仍用旧 shape mock
- **THEN** 真跑路径失败，暴露该不一致（红证可用：去掉真跑只剩 mock 时该 bug 不被捕获）

### Requirement: "真跑"要求按改动面判定，不要求全量真跑

本要求 SHALL 只对**跨边界装配/服务/IO 类**改动施加真跑义务；纯计算（纯函数、解析、格式化）与既有 mock 充分的单元测试 SHALL NOT 被强制真跑。判定 SHALL 由改动面（改了哪些模块：边界装配点 vs 纯逻辑）给出，写进验证说明，MUST NOT 一律要求全仓真跑（8GB 本机跑不动全量是既定约束）。

#### Scenario: 纯函数不被强制真跑

- **WHEN** 改动只碰纯函数（无进程/IO/边界形状消费）
- **THEN** 既有单测足够，不要求起真进程

#### Scenario: 边界改动被要求真跑

- **WHEN** 改动碰 descriptor 组合、服务启动、协议适配或数据落盘
- **THEN** 验证说明必须给出真跑路径，缺则不合格

### Requirement: Authenticity evidence is named, not implied

一个 change 的 tasks/验收 SHALL 为每处"必须真跑"的改动**具名**其真跑路径（哪个测试、真跑什么），MUST NOT 以"已测"含糊带过。这样 review 者能一眼看出"这条是真跑的、那条是 mock 的"。

#### Scenario: 验收写出真跑测试名

- **WHEN** 一个含边界装配的 change 报完成
- **THEN** 其验收条目点名真跑测试（如"真 ChildManager + 真磁盘的 X 测试"），而非仅"单元测试全绿"
