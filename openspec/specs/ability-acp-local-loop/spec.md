# ability-acp-local-loop Specification

## Purpose
提供不触网、不读生产凭据的 ACP Ability 离线闭环脚本与回归测试，验证凭证注入、stable 晋级刷新与回滚后的同会话无感版本切换。

## Requirements

### Requirement: 不触网的 ACP ability 闭环可一键复跑

`scripts/ability-acp-local-loop.mjs` SHALL 在本机临时数据库、stub 网关与假 ACP 子进程上跑通：发布 ability → 绑定会话 → 回合注入 ability 内容与网关凭证 → stable 晋级后同一会话下一回合无感刷新 → stable 回滚恢复旧版本；覆盖 `claude-code` 与 `doubao-acp` 两个 harness 名，不读生产凭据、不触外网。

#### Scenario: 同一常驻会话跨回合跟随通道晋级与回滚

- **WHEN** 绑定 `^1.0.0` 的会话完成首回合（1.0.0），随后把 stable 指到 1.1.0 并再次 runTurn，再把 stable 指回 1.0.0 并再次 runTurn
- **THEN** 三次回复分别包含对应版本 skill 内容，mountId 不变，digest 随版本变化/恢复；fake agent 读到的 env 含 stub `ANTHROPIC_BASE_URL`、minted token 与模型名

### Requirement: 本地闭环可作为回归测试

`test/ability-acp-local-loop.test.mjs` SHALL 用 `node --test` 执行脚本并断言 `ok===true`，失败时以非零退出暴露具体断言。

#### Scenario: 运行本地闭环测试通过

- **WHEN** 执行 `node --test test/ability-acp-local-loop.test.mjs`
- **THEN** 退出 0 且输出包含 pass 结果；无外部网络调用
