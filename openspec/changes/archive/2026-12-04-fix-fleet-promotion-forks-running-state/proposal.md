# Proposal

## Why

D7 晋升通道与既有 `agent-promotion-channel` spec 都要求：晋升 fork 的是**在跑实例的配置态**（当前 preset/配置/skills），并把「未包含项」如实呈现给主人。实现没做到：

1. **fork 的是模板不是运行态。** `POST /api/fleets/:id/promote`（`server/routes/fleets.js:4515-4528`）读 `getInstalledPack(packId).manifest`，把 `manifest.fleet / manifest.agents / manifest.mcpServers / manifest.skills` 原样搬进草稿。实例在 fleet DB 里的调优——成员 `model/fallbackModel/effort/cadence/kpiSlots/workbench`、`fleet.orchestration`、实例化后已替换的参数槽——全部看不到；参数槽团队晋升后拿回的是带 `{{param}}` 的模板，要重新填参才可能落地。同一 fleet 的详情读面用的是 `db.listMembers(fleet.id)` 的运行值，说明运行态本可取，只是晋升端点没走。
2. **确认界面在生产显示裸 i18n key。** 对话框引用的 8 个 `fleets.promote.*` 文案在 zh-CN/en/ja/fr/es 五语中全部缺失，i18next 无 en 兜底，生产打开晋升确认框看到的是 `fleets.promote.title` 等原文。`scripts/check-locales.js` 把这组键记在存量基线 `scripts/locale-coverage-baseline.txt`，所以 CI 恒绿、无人发现。D7 承诺的「如实呈现 fork 范围」对用户实际不可读。

## What Changes

- 晋升内容改由实例运行态生成：`db.listMembers(fleet.id)` 的成员运行补丁 + `fleet.orchestration` + 实例化后的参数值，取代 `getInstalledPack(...).manifest` 模板。
- 保留既有 provenance（来源实例/时间/pack id+版本）与 `excluded: ["记忆","会话历史"]` 语义。
- 五语补齐 `fleets.promote.{title,body,forked,notForked,ok,action,notConfigured,noOrigin}`，并删除 `scripts/locale-coverage-baseline.txt` 中对应的存量行。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。本变更是对既有 `agent-promotion-channel` 需求的实现修正，`.openspec.yaml` 设 `skip_specs: true`，不新增 spec 增量。

## Impact

- `server/routes/fleets.js`：`POST /:id/promote` 的草稿内容组装。
- `web/src/pages/FleetsPage.tsx`：无逻辑变化，仅依赖补齐文案。
- `web/src/locales/{zh-CN,en,ja,fr,es}/common.json`：新增 `fleets.promote` 块。
- `scripts/locale-coverage-baseline.txt`：移除对应存量行。

**Non-goals**：不 fork 记忆与会话历史；不改供给域 Studio 侧发布闸；不改 `FleetsPage` 交互结构。
