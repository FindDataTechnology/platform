# Design

## Context

`installPack` 的写入是「按新 manifest 遍历 upsert」，`upsertInstalledPack` 最后写一行 full manifest。`uninstallPack` 才做整体清扫。升级因此只覆盖重叠 id，消失的 id 残留。`uninstallPreview`（:590）已实现 modified 判定（比较存储 shape 与 manifest 的 body/files/frontmatter），可直接复用其逻辑。

## Decisions

### D1 在安装路径识别「升级」，剪枝集合 = 旧拥有行 − 新声明

`installPack` 开头已有 `packId`；用 `db.getInstalledPack(packId)` 判断是否已装（升级）并取旧 manifest。剪枝集合：
- skills：`db.listCustomSkillsByPack(packId)` 的 name 集合 − 新 `manifest.skills` 的 name 集合。
- bots：`packOwnedBots(packId, 旧manifest)` 的 bot id 集合 − 新 `manifest.bots` 的 id 集合。

在写完新行之后执行删除，确保「共存的重叠项」已更新、只删消失项。

### D2 删除动作复用既有原语

- skill：`db.deleteCustomSkill(name)` + `skillMaterialize.removeSkill(name)`。
- bot：`bots.stop(row.id)` + `db.deleteBot(row.id)`；操作者凭据按卸载同法进 detach ledger（与 `uninstallPack` 一致，不丢凭据）。
- 不改 `removePackSkills` 的整体删除——升级不能整根清，只删单项。

### D3 被修改的项：沿用卸载的 force 语义，不静默删

复用 `uninstallPreview` 的 modified 判定（body/files/frontmatter 任一变化）。升级时：
- 默认（无 force）：被修改的待删项**保留**，并在 `report.pruned.keptModified` 点名，UI 提示「这些旧能力已不在新版本，但你改过，未删除」。
- 若调用方传 `force`（安装接口需支持透传），才删除。
这样既不销毁用户编辑，也不假装升级干净。与卸载「modified 需要 force」同构。

### D4 报告字段

`report.pruned = { skills: [...], bots: [...], keptModified: [...] }`；UI（PackInstallReport）可选渲染，但不改既有字段语义。

## Risks / Trade-offs

- **静默删除的诱惑**：直接删最省事，但会销毁用户编辑；D3 明确保留并报出，是刻意选择。
- **bot 凭据**：删除行前把操作者凭据写入 detach ledger（与卸载同法），否则用户重装后要重新配渠道。
- **共享 MCP 配置**：不属 pack 自有行，剪枝不碰（沿用卸载的「保留共享 MCP 配置」）。
- **幂等**：同版本重装时旧=新，剪枝集合为空；须有测试保证不会误删。

## Test Plan

- 新/扩测试：v1 装 skills A、B 与 bot X → 升级 v2（只有 A）→ 断言 B 的 `custom_skills` 行不存在、materialized 目录不存在、`report.pruned.skills` 含 B；bot X 行不存在且凭据进 ledger。
- 负例：用户改了 B 再升级 → B 仍在、`keptModified` 含 B；传 force 后才删。
- 幂等：v2 重装 v2 → 剪枝集合为空、无删除调用。
- 回归：重叠 skill A 的 content 被更新为新版本、bot 的 enabled/credentials 保持。
