# Tasks

## 1. 删除陈旧基线（键已五语齐全）

- [ ] 1.1 从 `scripts/locale-coverage-baseline.txt` 删除以下 30 行（已验证五语均存在）：
  `fleets.credentialPack.{connect,loadFailed,loading,missingPacks,needFills,noCredential,ready,reasonFallback,title,unknown,unreadable}`、`fleets.ops.{export,exportFailed,exportOk,promote}`、`packs.editor.pillars.{clearConsole,dashboardHint,distill,guidancePlaceholder,guidanceTitle,headline,hint,memoryHint,previewTitle,readBudget,readScope,storeHome,title,undeclared,writeAuthority}`。
  验证：`node scripts/check-locales.js` 的 baselineStale 计数下降对应条数。

## 2. 补/清 43 个裸键（五语全缺，被活组件引用）

逐键判断：活组件在用 → 五语补真实文案；死代码 → 删 `t()` 调用。清单：
- `botsPage.allowedSenders / allowedSendersHint / allowedSendersPlaceholder / allowedSendersRequiredForTools / senderBlocked`（BotsPage.tsx）
- `extensions.mcp.advanced`（MCP 市场卡）
- `inputRequest.pending`（InputRequestCard.tsx）
- `memory.declaration.title / hint / degraded / unexecutedList`（MemoryDrawer.tsx）
- `packs.editor.mcpDescription / mcpDescriptionEn`（PackDraftsView/PackPillarsEditor）
- `studio.acceptance.{add,anyPost,expect,id,overCap,rubric,title}`
- `studio.post.{add,addSlot,cadence,cadenceCustom,cadenceDaily,cadenceHourly,cadenceInvalid,cadenceNone,kpiSlots,name,noParent,parent,promptPlaceholder,promptRequired,remove,save,slotKey,slotLabel,slotUnit,title,titleRequired,tzPlaceholder,untitled}`（PostDrawer.tsx）

- [ ] 2.1 逐组件确认可达性（活/死），活组件补齐五语，死组件删调用。验证：`grep t("<key>")` 对应调用要么消失、要么五语命中。
- [ ] 2.2 补完后从基线删除对应行。验证：基线只剩真正在途项（带日期）。

## 3. 闸的诚实（防基线再膨胀）

- [ ] 3.1 `check-locales.js` 的 `baselineStale`：至少让 CI 可见（现有 console 提示）；如可，stale 超阈值或基线项超龄（>N 天）判红/告警。
- [ ] 3.2 基线新增项必须带日期+车道，写明清理预期。

## 4. 验收

- [ ] 4.1 `node scripts/check-locales.js` 通过且 baselineStale=0；基线文件显著缩小。
- [ ] 4.2 真机：BotsPage/PostDrawer/MemoryDrawer/InputRequestCard/MCP 市场任一语言下不再出现裸键。附证据。
