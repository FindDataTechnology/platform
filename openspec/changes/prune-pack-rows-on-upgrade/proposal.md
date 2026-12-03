# Proposal

## Why

`pack-store.js` 的头注释说「the pack's own rows are replaced on reinstall/upgrade」。对**重叠的 id** 成立（安装循环对 `manifest.skills`/`manifest.bots` 做 upsert），但对**新版本里消失的 id 不成立**：

- `installPack`（`pack-store.js:341`）只遍历新 manifest 里的 skills/bots 写库，最后 `db.upsertInstalledPack`（约 :548）；它从不删除旧版本装过、新版本已不声明的行。
- 删除只发生在 `uninstallPack`（:636）：`db.deleteCustomSkillsByPack`、`skillMaterialize.removePackSkills`、`db.deleteBot` 全在卸载路径。

可复现后果：装 v1（skills A、B）→ 市场发布 v2（只有 A）→ 重装 v2，B 仍在 `custom_skills` 里、materialized 目录仍在、仍可被调用；bot 同理。用户以为自己升级到了 v2，实际保留着 v2 已移除的能力。这不是显示问题，是可调用的残留。

现有测试 `scripts/test-pack-skill-install.mjs:132`（"upgrade replaces files wholesale and the stale sweep drops removed files"）只覆盖**单个 skill 内部的辅助文件**清扫，不覆盖「skill/bot 整体从 manifest 消失」。全仓无此覆盖。

## What Changes

- **升级/重装时对消失的 pack 自有行做剪枝**：当 `installPack` 检测到该 `packId` 已有安装行（升级路径），在写入新版本行之后，比较「旧安装行拥有的 skills/bots」与「新 manifest 声明的 skills/bots」，删除仅存在于旧版本的那些——DB 行、materialized 文件、运行中的 bot 条目一并处理。目标是「安装后的能力集 = 新 manifest 声明集」。
- **保护用户修改**：若被丢弃的 skill 在安装后被用户改过（沿用 `uninstallPreview` 的 modified 判定），MUST NOT 静默删除；升级须把该 skill 列入报告的「保留/需确认」并沿用卸载的 force 语义，或直接拒绝升级并点名。不得无声销毁用户编辑。
- **报告可读**：安装报告 MUST 列出本次剪枝了哪些 skill/bot（以及哪些因被修改而保留），供 UI 呈现。
- **幂等**：重装同版本或新版本声明与已装完全一致时，剪枝集合为空、不改任何现有行。

非目标（明确不做，登记理由）：**安装全程事务化**——`installMcpRef` 被设计为不抛（`:277-338`），中途抛错窗口很小，单独立项更合适；**bench `share` 导入到外部 store 的卸载回滚**——属「特意保留」语义，需先确认产品口径，不并入本变更。

## Capabilities

### New Capabilities

- `pack-upgrade-reconciliation`：升级/重装一个 pack 时，安装后的能力集 MUST 等于新 manifest 的声明集——新版本移除的 skill/bot 必须被剪枝（行、文件、运行条目）；被用户修改的项不得静默删除。

### Modified Capabilities

（无——不改安装/卸载的既有语义，只补上「升级」这条路径的收尾。）

## Impact

- `pack-store.js`：`installPack` 在 `upsertInstalledPack` 前/后识别升级并调用剪枝；复用 `db.listCustomSkillsByPack`、`db.deleteCustomSkill`、`skillMaterialize.removeSkill`、`packOwnedBots`、`db.deleteBot`。
- `db.js`：可能无需新函数（按 name/id 删除已存在）；若需要「按 pack 列出 bot 行」已有 `packOwnedBots` 组合。
- 报告结构：`report` 增一个剪枝清单字段（如 `pruned: { skills: string[], bots: string[] }` 与 `keptModified`）。
- 测试：`scripts/test-pack-skill-install.mjs` 或新脚本增「v1(A,B)→v2(A) 后 B 不在库/不在盘」「bot 同理」「被修改的 B 不静默删」三条。
