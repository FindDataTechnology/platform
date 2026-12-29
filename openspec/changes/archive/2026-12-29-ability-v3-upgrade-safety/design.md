# Design: ability-v3-upgrade-safety

## 1. 版本差异 (`ability-diff/1`)

`diffAbilityManifests` 只依赖两个 manifest 对象，确定性输出：

- `bump`: semver 段比较（major/minor/patch/prerelease/none/unknown）。
- `breaking`: `{ declared, previouslyDeclared, semverMajor, notes }`。
- `contract.changed/fields`: 仅在顶层字段值 JSON 规范形不一致时列入 changed 字段，附 `from/to`。
- `skills`: 按 name 匹配，`content` 不同计入 `changed`，`unchangedCount` 记录未变数量。
- `mcpServers`: 按 `registryName` 匹配，输出 added/removed/changed（allowTools 增删 + required 变化）与 unchangedCount。
- `permissions`: 去重排序后集合差。
- `metadata.changedFields`: `name/description/owner/domain`。
- `changed`: 上述任何 section/metadata 发生变化（仅版本号变化时为 false）。
- `warnings`: advisory 代码列表，不参与任何门禁；发布/生命周期门禁保持原样。

## 2. 通道切换影响预览 (`ability-channel-impact/1`)

`validateChannelTarget` 从 `setChannel` 抽出，保持原有错误码/状态码不变。`previewChannelMove`：

1. 校验目标通道/版本（同 setChannel：404/409/400）。
2. 扫描 `ability_mounts` 中所有 refs 含目标 ability 的挂载。
3. 对每个挂载使用 `versionsCatalogFor(refs)` 建当前目录，并将候选通道指针覆盖为 `cleanChannel -> cleanVersion`。
4. 调用 `resolveAbilityBindings` 重新解析：
   - 失败 -> `blocked`（附 before 与 errors）；
   - 成功且目标 ability 版本/digest 与旧 snapshot 不同 -> `affected`；
   - 否则 -> `unchangedCount`。
5. 不执行任何 INSERT/UPDATE/DELETE。

```text
previewChannelMove:
setChannel validation ──► validateChannelTarget
ability_mounts rows ──► refs filter ──► versionsCatalogFor (override channel) ──► resolveAbilityBindings
                                   ├─ ok & changed  -> affected
                                   ├─ ok & same     -> unchanged
                                   └─ !ok           -> blocked
```

语义说明：`resolveAbilityBindings` 目前只在 ref 的 `range` 为空/`*`/`latest` 时用 channel 指针收窄候选；带固定 range（如 `^1.0.0`）的挂载按 range 在所有 active 版本里独立选版本，所以不受 stable 指针前移影响，归入 unchanged。该行为保持现状，不在本次改变解析语义。

## 3. 路由与 CLI

- `GET /api/abilities/:id/diff?from=&to=`：缺参 400 `ability_diff_params_required`；版本不存在 404；返回 `{ok:true, diff}`。
- `GET /api/abilities/:id/channels/:channel/impact?version=`：缺参 400 `ability_impact_version_required`；目标校验错误透传；返回 `{ok:true, schema:"ability-channel-impact/1", impact, diff}`（无 fromVersion 时 diff=null）。
- CLI `ability diff` / `ability impact` 复用 store 方法，单行 JSON，缺参退出 2。

## 4. 可见面

- `AbilityCatalogView` 展开后渲染版本差异面板（from/to 下拉，默认 previous→current），自动请求 diff 并展示摘要、差异 section 与 warnings。
- 通道管理器中 stable 与自定义通道各加「预览影响」按钮，调用 impact 接口并在区块下渲染消费总数、affected/unchanged/blocked、受影响挂载清单与 diff warnings。预览状态在切换目标或移动成功后清空。
- 新增文案进入 zh-CN/en/ja/fr/es 五个 locale 的 `domainsPage.abilityCatalog.versioned`。
