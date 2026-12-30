# ability-layer-evidence Specification

## Purpose

锁定 `ability-layer` 蓝图 7 条已实现故事的 15 条验收场景的证据口径：版本化 ability 对象与纯解析内核、
注册表 API/CLI/可见面、写路径 RBAC 与契约/巡检、版本 diff 与通道移动影响预览、版本级健康与契约归因、
通道晋级门禁/回滚/灰度/outcome、领域能力确定性导入。证据以仓内可复跑 `node --test` 命令为准（临时
sqlite / 本地路由 harness），辅以 `docs/ability-layer.md` §6 的线上实证记录，并完成 `acceptance.yaml`
声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: acc-ability-versioned-object 证据

`lib/ability-store.js` 与 `packages/facet-kernel/src/ability.js` SHALL 证明发布版本不可变、跨 major
必须声明破坏性、纯解析内核按 range/通道/生命周期/灰度 cohort 产出确定性挂载快照。

#### Scenario: 同版本不同内容被拒、跨 major 需声明 breaking、解析与 rollout bucket 确定

- **WHEN** 运行 `node --test --test-name-pattern "publish requires compatibility.breaking|cross-major publish gate" lib/ability-store.test.js facet/ability-routes.test.mjs` 与 `node --test packages/facet-kernel/src/ability.test.js`
- **THEN** 两条命令均 exit 0（2 pass；14 pass）：同版本不同内容被拒绝、跨 major 未声明 `compatibility.breaking` 被拒（400 + 明确错误码）、声明后发布成功；`resolveAbilityBindings` 按 semver range/通配通道解析出不可变快照并执行 lifecycle 门禁，百分比 rollout 只作用于通配绑定且同 cohortKey 结果确定；`diffAbilityManifests` 给出 bump/breaking/sections/warnings

### Requirement: acc-ability-registry-api 证据

注册表 HTTP 路由、`facet ability` CLI 与 `web/src/lib/abilities-client` SHALL 在同一契约下工作：
读路由公开、写路由需 creators/platform、resolve/mounts/relations/executions/diff/health/stats 行为一致。

#### Scenario: 路由、CLI 与客户端契约测试全绿

- **WHEN** 运行 `node --test facet/ability-routes.test.mjs` 与 `node --test facet/cli/ability-commands.test.mjs web/src/lib/abilities-client.test.mjs`
- **THEN** 两条命令均 exit 0（11 pass；19 pass），覆盖 publish/list/detail/version/resolve/refresh/packId、谱系与 spawn 执行路由、通道指针移动与审计、mounts 分页/过期标记/批量刷新、统计、生命周期状态校验、v3 diff/impact、v4 health、v6/v7/v8 晋级/回滚/灰度/outcome 路由，以及 CLI 子命令与前端客户端的调用与错误映射

### Requirement: acc-ability-rbac-operator 证据

ability 写路径 SHALL 统一走 `lib/rbac-decision.js` 裁决点（无身份 401、deny 优先、未知 action fail-closed、
策略不缓存）且挂载漂移巡检 MUST 只读可复跑。

#### Scenario: RBAC 裁决与挂载巡检测试通过

- **WHEN** 运行 `node --test test/ability-v2-rbac.test.mjs` 与 `node --test test/ability-mount-patrol.test.mjs`
- **THEN** 两条命令均 exit 0（3 pass；2 pass）：无身份 401、越权拒绝、授权组可通过；挂载落后 stable 被只读识别，dry-run 不改指针，真实刷新写审计

### Requirement: acc-ability-upgrade-safety 证据

不可变版本之间 `getAbilityDiff` SHALL 返回确定性 `ability-diff/1`；`previewChannelMove` SHALL 返回只读
`ability-channel-impact/1` 并按受影响/未变化/被阻断分类现有挂载。

#### Scenario: 版本 diff 与通道移动影响预览可复跑

- **WHEN** 运行 `node --test --test-name-pattern "v3 store: getAbilityDiff" lib/ability-store.test.js` 与 `node --test --test-name-pattern "v3 store: previewChannelMove" lib/ability-store.test.js`
- **THEN** 两条命令均 exit 0（各 1 pass）：diff 报告 bump/breaking/sections，缺失版本明确报错；预览只读、不移动通道指针、挂载分类正确

### Requirement: acc-ability-runtime-health 证据

`getAbilityHealth` SHALL 返回只读 `ability-health/1`；契约事件 SHALL 按 `abilityEntries` 逐版本归因，
旧 `ability_contract_events` 表自动补齐列且历史行可读。

#### Scenario: 健康报告与契约事件归因测试通过

- **WHEN** 运行 `node --test --test-name-pattern "v4 store: getAbilityHealth" lib/ability-store.test.js` 与 `node --test --test-name-pattern "v5 store" lib/ability-store.test.js`
- **THEN** 两条命令均 exit 0（1 pass；2 pass）：健康报告按版本汇总挂载/spawn/契约通过/阻断并校验 windowDays；v5 契约事件带版本归因、可按版本过滤，旧表补列后历史行仍可读

### Requirement: acc-ability-channel-governance 证据

通道晋级门禁 SHALL 三态决策（allow / confirmation_required / blocked）且 fail-closed；回滚、防振荡、
灰度分流、spawn outcome 聚合与 HTTP 路由 SHALL 与 store 契约一致。

#### Scenario: 晋级门禁脚本、store v6–v8 与路由均通过

- **WHEN** 运行 `node --test scripts/test-ability-channel-guard.mjs`、`node --test --test-name-pattern "v6 store|v7 store|v8 store" lib/ability-store.test.js` 与 `node --test --test-name-pattern "v6/v7/v8 routes" facet/ability-routes.test.mjs`
- **THEN** 三条命令均 exit 0（2 pass；3 pass；1 pass）：正常样本 allow、样本不足/退化 blocked、高风险差异需显式确认；晋级/回滚只移动指针并追加审计、防振荡生效、rollout 覆盖确定性且输入校验严格、outcome 聚合拒绝非法观测；HTTP 路由鉴权与错误码一致

### Requirement: acc-ability-domain-import 证据

`scripts/ability-domain-import.mjs` SHALL 从 domains.json 生成确定性 ability/1 manifest（ready/blocked
切分、缺技能不占位），dry-run 不写 HTTP、apply 只发 ready 且重复执行幂等；`--write-pack-refs` 合并保留
已有 refs 并只追加缺失项。

#### Scenario: 导入器单测与 pack refs 回写测试通过

- **WHEN** 运行 `node --test scripts/test-ability-domain-import.mjs` 与 `node --test --test-name-pattern "mergePackAbilityRefs|write-pack-refs dry-run" scripts/test-ability-domain-import.mjs`
- **THEN** 两条命令均 exit 0（8 pass；2 pass）：dry-run 报告确定性、manifest 通过 `validateAbilityManifest`、apply 幂等且 blocked 从不发布、失败路径非零退出并给清晰错误；pack refs 合并保留已有并幂等追加 ready refs、不触碰 blocked

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/ability-layer-evidence/acceptance.yaml` SHALL 以 15 条 `command-succeeds` 覆盖 7 条故事的
全部场景；`product-blueprints/ability-layer.yaml` MUST 在这 7 条故事的 `links.changes` 登记本 change 且
`status` 保持 `draft`，规划故事 `us-ability-multi-domain-rollout` 不补证据。

#### Scenario: 声明有效、蓝图 strict 通过且无单侧关系

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs ability-layer-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/ability-layer.yaml` 与 `node scripts/check-product-blueprint.mjs changes --json`
- **THEN** 前者输出 15 scenario declaration(s) valid（exit 0）；蓝图 strict 通过（8 stories, version 1）；本 change 在 changes 报告中无双侧不一致（RELATION_ONE_SIDED）错误与故事声明缺失错误