# Design

## Context

四个实锤（记忆+skill 文档）：
1. 两把键混淆：wgk-/sk- 前缀本是域标识，但用户极易混用（facet-connect skill 已写「两把键别混」但 CLI 不强制）
2. 解析链不透明：`facet harness set-default doubao` 后 `facet chat --harness doubao` 报错（chat 只收 dsh|acp），而 `tide dispatch --harness doubao` 生效 —— 三命令对同名 flag 语义不同，技能文档只在字里行间暗示
3. 凭据互覆盖：`~/.facet/credentials.json` 扁平，`facet connect` 与 `facet provider` 写同一个文件不同字段，易覆盖
4. pack 哈内斯生效时机模糊：skill 只说「chat/tide 派发都走这条解析」，没说是否即时生效

## Goals / Non-Goals

**Goals**
- 键域分组 CLI 强制互斥
- 解析链可视化（`facet harness explain`）
- 凭据分域存储互不覆盖，旧格式自动迁移
- pack 哈内斯即时生效，技能/help 显性标注

**Non-Goals**
- 不改哈内斯底层逻辑（dsh/acp/外部 ACP 适配）
- 不改 BYOK 落盘加密（权限 0600 保持）

## Decisions

**D1：`facet key` 分组互斥。** `facet key tool` 管 wgk-，`facet key model` 管 sk-。CLI 层面强制前缀校验（wgk- 进 tool，sk- 进 model），跨组报错并给正确命令。

**D2：`facet harness explain` 可视化解析链。** 打印 5 层（显式/agent/pack/global/builtin），标注来源。help 与技能同步标注：`facet chat --harness` 只收 `dsh|acp`，`tide dispatch --harness` 接收具体名（doubao/claude/...）。

**D3：凭据分域存储 + 惰性迁移。** `credentials.json` 改 `{tool_keys:{}, model_keys:{}}`。读时按 wgk-/sk- 前缀自动分域迁移旧扁平格式。写时按域分组。两域互不覆盖，`facet connect --show` 只看 tool_keys，`facet provider --show` 只看 model_keys。

**D4：pack 哈内斯即时生效。** `facet harness set --pack` 只改内存/台账，下一次 `facet chat --pack` 读取时即时生效，无需重装。技能/help 显性标注「即时生效、无需重装」。

## Risks / Trade-offs

- [旧 credentials.json 迁移] → 惰性：首次读取时按前缀分域、写回新结构，幂等、不丢键
- [pack 哈内斯即时生效但已装技能缓存] → 技能物化在 harness 目录，harness 解析是运行时的，不受影响；若担心技能缓存可加 `facet install --force` 刷新，但非必须
- [explain 输出格式] → 纯文本树形，机器可解析（每行 `层级: 值 (source: ...)`），技能可直接消费

## Migration Plan

1. `facet/cli/facet.js`：`facet key` 分组、`facet harness explain`、凭据分域读写/迁移、pack 哈内斯即时生效
2. `~/.facet/credentials.json` 结构变更（惰性迁移）
3. 技能：facet-harness / facet-connect / facet-chat / tide-dispatch 补键域区分、解析链差异、即时生效说明
4. 收口：validate → archive

## Open Questions

无。