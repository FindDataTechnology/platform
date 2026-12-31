# live-stage-server-in-repo Specification

## Purpose

直播舞台在分层仓内可被机检验收：舞台页服务能真起且运行态/端口可配置，caster 与 browse 不再依赖
`D:/live-stage` 盘符，能力契约自检能在仓内直接复跑。

## ADDED Requirements

### Requirement: 舞台页服务在分层仓内真起且运行态可配置

`live-stage/server/server.mjs` MUST 按 `STAGE_PORT` 监听、按 `LIVE_STAGE_ROOT` 写运行态，
`/stage.html`、`/layout.js`、`/ability/stage-present/runtime.js`、`/layout.json`、`/state` MUST 返回 200；
源码 MUST NOT 含盘符路径或内网 IP 字面值。`caster.mjs` MUST 跟 `LIVE_STAGE_ROOT` 与 `CDP_PORT`；
`browse.mjs` MUST 按文件位置解析仓内 `scripts/scripts.json`，无参退出码 2 并列出脚本名。

#### Scenario: A1–A4 舞台服务 / caster / browse 机检

- **WHEN** 在临时运行态根与自定义端口下启动服务或运行脚本
- **THEN** 各端点 200、运行态写临时根不写代码树；源码无盘符/内网字面值；browse 列出脚本名

### Requirement: 能力契约自检在分层仓内可跑

`live-stage/ability/tests/test-ability-contract.mjs`、`test-meeting-channel.mjs`、`test-meeting-presence.mjs`
MUST 在分层仓真子进程通过，且 `live-stage/test/ability-contract.test.mjs` 可在 `node --test live-stage/test/` 下复跑。

#### Scenario: A1 4 能力 × 4 频道契约与门面真加载

- **WHEN** 跑能力契约自检
- **THEN** 三个自检全部通过，voice-tts 门面按代码树找到 `server/tts.mjs`
