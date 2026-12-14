# Design — cast-manifest-carries-i18n

## Context

`assembleManifest(content)`（`server/blueprint-validate.js:319`）是蓝图 `content` → pack `manifest`
的唯一映射点，`buildCastManifest`（同文件 `:452`）调它、`validateBlueprint`（`:349`）用它产
`manifestPreview`。它当前逐个手挑字段：

```js
const manifest = { name, description, category };
if (Array.isArray(content?.tags)) manifest.tags = content.tags;
if (content?.agents !== undefined) manifest.agents = content.agents;
if (content?.mcpServers !== undefined) manifest.mcpServers = content.mcpServers;
if (Array.isArray(content?.skills)) manifest.skills = content.skills;
if (kind === "team" && content?.fleet !== undefined) manifest.fleet = content.fleet;
```

官方发版门 `officialEnGateBody(manifest)` 读 `manifest.i18n.en`（`lib/pack-locale-coverage.js:24`
的 `blockFor`），并对 `orgSurface(manifest)` 的每条路径核覆盖。`assembleManifest` 不产 `i18n`，
所以官方作者的蓝图铸造产物在门处恒缺覆盖。

## Goals / Non-Goals

**Goals**：蓝图声明的 i18n 原样进入铸造产物；无 i18n 时产物与今天逐字节一致；官方作者经创作台
铸造团队模板能过官方 en 门。

**Non-Goals**：不做创作台可视化翻译编辑器（作者走 JSON 轨）；不改发布门判据或开关；不把 i18n
自动生成/机器翻译塞进去（门只核对「作者声明的组织面有对应译文」，无中生有不是本 change 的事）。

## Decisions

### D1：透传形状 = `content.i18n` 原样，不加壳不重排

**选择**：`if (content?.i18n && typeof content.i18n === "object" && !Array.isArray(content.i18n)) manifest.i18n = content.i18n;`

**理由**：`blockFor` 已按 `manifest.i18n[locale]` 取值、`pathCovered` 按 `block.name` /
`block.agents[id].name` 等读——与 `content.i18n` 的自然形状一致。原样透传让作者在 JSON 轨写的
就是最终产物，零二次解释。

**备选**：转换到别的键名（如 `manifest.locales`）。否决：门和审计都硬编码读 `manifest.i18n`，
改名要动门、动 audit 脚本、动详情面，扩大面且无收益。

### D2：无视非对象/数组，而非报错

**选择**：`i18n` 是数组或字符串时**忽略**（不加键），不抛。

**理由**：与相邻字段的容错一致（`tags` 用 `Array.isArray` 守卫、`skills` 同理）。一个写歪的
`i18n` 不该让整份蓝图的校验链炸；它会以「门仍缺覆盖」的形态暴露，作者按 422 的 itemized 路径修。
**不做静默吞**：门会报 `0/N covered`，缺什么一目了然。

### D3：不碰发布门

门的判据（`officialEnGateBody`）、开关（`PACK_OFFICIAL_EN_GATE`）都不动。断链在生产者（不透传），
不在守卫（不该放行没覆盖的官方包）。修生产者才是对的。

## Risks / Trade-offs

- **[旧蓝图 content 意外含一个名为 i18n 的杂项]** → 极不可能；若真含非对象值，D2 守卫忽略。
  若是合法 i18n 对象，进产物反而正是期望。
- **[作者以为有可视化翻译编辑器]** → 本 change 不含 UI；入口是 JSON 轨（两轨同源既有纪律），
  proposal 与文档写清。
- **[透传后 manifest 体积增大]** → i18n 是显示层文本，量级与 name/description 同阶，可忽略。

## Migration Plan

无数据迁移：纯读时透传。旧蓝图（无 `content.i18n`）产物逐字节不变。回滚 = 删那一行。

## Open Questions

- 创作台可视化 i18n 编辑器是否另立 change？倾向是，但不在本单范围。
