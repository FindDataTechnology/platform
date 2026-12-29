# Change: ability-v3-upgrade-safety

## Why

Ability 层已经能发布不可变版本、移动通道、刷新挂载，并在 v2 补上 RBAC、授权/契约事件、领域导入回写与挂载巡检。但运营在晋级 `stable` 或回滚通道前，仍缺少两件升级安全能力：一是看不到两个不可变版本之间到底改了什么（契约、技能、MCP、权限、元数据与破坏性声明），二是看不到通道指针移动会影响哪些已记录挂载、哪些会保持不变或解析失败。本次迭代补齐只读的版本差异与通道切换影响预览，并接入 CLI 与 `#/abilities` 可见面；仍然只做本地验证并合入 `gitee/main`，不部署线上。

## What Changes

1. **版本差异内核**：`packages/facet-kernel/src/ability.js` 新增纯函数 `diffAbilityManifests(fromManifest, toManifest)`，输出 `ability-diff/1`（semver bump、breaking 声明、contract/skills/mcpServers/permissions/metadata 差异与 advisory warnings）；在 kernel index 导出。
2. **Store 与 HTTP 读面**：`lib/ability-store.js` 新增 `getAbilityDiff` 与 `previewChannelMove`；`previewChannelMove` 与 `setChannel` 共享 `validateChannelTarget` 目标校验并只读评估所有引用该 ability 的挂载（affected/unchanged/blocked），不写通道、挂载或事件。新增 `GET /api/abilities/:id/diff?from=&to=` 与 `GET /api/abilities/:id/channels/:channel/impact?version=`；新增读路由同步进 `rbac-host-wire-gen` 产物。
3. **CLI**：`facet ability diff <id> --from --to`、`facet ability impact <id> --version [--channel]`；同步 `facet ability` 帮助里的 v2/v3 子命令与选项。
4. **可见面**：`abilities-client.ts` 新增类型与 `getVersionedAbilityDiff` / `getVersionedAbilityChannelImpact`；`AbilityCatalogView.tsx` 增加版本差异面板与 stable/自定义通道影响预览按钮；五语言 locale 同步。
5. **测试、文档与 OpenSpec**：补 kernel/store/route/CLI/client 测试，更新 `docs/ability-layer.md`，归档本 change 并生成主 spec `ability-upgrade-safety`。

## Non-goals

- 不做自动回滚、不做升级编排或自动阻止 channel move；
- 不做依赖图、能力市场或跨 ability 影响分析；
- 不部署线上。

## Impact

- 新增：`openspec/changes/ability-v3-upgrade-safety/*`
- 修改：`packages/facet-kernel/src/{ability.js,index.js,ability.test.js}`、`lib/ability-store.js`、`lib/ability-store.test.js`、`facet/ability-routes.js`、`facet/ability-routes.test.mjs`、`facet/cli/{ability-commands.mjs,ability-commands.test.mjs,facet.js}`、`web/src/lib/{abilities-client.ts,abilities-client.test.mjs}`、`web/src/components/domain/AbilityCatalogView.tsx`、五语言 locale、`docs/ability-layer.md`、`rbac/services/facet-host.json` 生成产物
