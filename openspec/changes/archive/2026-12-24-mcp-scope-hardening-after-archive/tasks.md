# Tasks

> 归档状态：`cell-mcp-scoped-isolation` 已归档（`4df9f5bdd`）。本 change 只收归档后的三处硬化，编号独立。
> 纪律：勾选必须带 path:line / 命令 / 真机证据；未上真机的项保持未勾。

## 1. off 基线重锚（1.6 复活）

- [x] 1.1 确认 `test-mcp-compose-off-snapshot` 全红的真实原因：`scripts/fixtures/mcp-compose-off.golden.yml` 捕获于 `c133d686`（1325B），trunk 已加远端 `reconnect` 与 `startupTimeoutMs: 15000` 钉定，实测输出 1739B，漂移点 byte 551。（`node scripts/test-mcp-compose-off-snapshot.mjs` → 三输入 + 真红共 4 红；报错原文 `output drifted … at byte 551 (actual 1739 bytes, baseline 1325 bytes)`）
- [x] 1.2 在「合入前 trunk」`cc47583c5` 上用同一夹具重捕两份 golden，并同步改夹具注释（含重捕理由）。（worktree `/tmp/ship4-base` @ `cc47583c5` + `scripts/capture-off-goldens.mjs`；重捕 `mcp-compose-off.golden.yml` 1739B、`mcp-compose-off-tool-filter.golden.json` 180B；注释见 `scripts/fixtures/mcp-compose-off-scenario.mjs:4-11`）
- [x] 1.3 复跑：三输入逐字节相等，且一字节篡改必失败（真红仍在）。（`node scripts/test-mcp-compose-off-snapshot.mjs` → 5/5 pass）

## 2. 损坏面的降级方向

- [x] 2.1 `mcpToolGuardReasonFor` 解析 face 前先判 `byPreset[preset].mcpTools` 可读性；不可读走 `degradedGuardReason`（shared-only / 全拒），不再落 closed face。（`dsh-profile-template/platform-tool-scope.js:279-292`）
- [x] 2.2 清理因此失效的 `isEmptyMcpTools`（biome `noUnusedVariables`）。（同文件，`npx biome check` 无 error）
- [x] 2.3 复跑：段损坏只放 shared、无 `scope.shared` 全拒、整份不可读不 fail-open 三条同时绿。（`node scripts/test-mcp-closed-world-guard.mjs` → 11/11 pass）

## 3. 裁剪档位（4.x 复活）

- [x] 3.1 组合侧把两路输入一起贯通：`streamingPresets`（在跑回合）与 `presetPriorities`（显式档位）都传进 `writeMcpPatch`，签名与调用点同时扩。（`dsh-profile.js` `writeMcpPatch` 签名 + `writeMcpPatchInner` 调用；`server/agent-session.js:1162,1250,1278` 三处 `writeMcpPatch` 透传）
- [x] 3.2 档位落成 `streaming.has(preset) ? 3 : presetTier(preset)`，`presetTier` 默认 2、其他活跃 1，显式 `presetPriorities` 覆盖默认值；`lib/cell-mcp-budget.js` 的 `prunePrivateToBudget` 消费 `priorities`，逐条点名丢弃原因。（`dsh-profile.js:2824-2850`）
- [x] 3.3 修测试夹具的跨用例依赖：`bulk-*` 由「shared-only」用例故意删除，档位用例改为**自备** 31 条（不再依赖执行顺序）。（`scripts/test-mcp-scope-compose-union.mjs:254-262`）
- [x] 3.4 复跑：档位用例、私有预算、组合并集三套同时绿。（`test-mcp-scope-compose-union` 10/10、`test-cell-mcp-budget-scoped` 7/7、`test-cell-mcp-budget` 26/26）

## 4. 合入与回归

- [x] 4.1 合并线（`integrate/ship4`）跑通受影响的 11 套 + 外围 10 套：`mcp-scope-compose-union 10`、`mcp-closed-world-guard 11`、`mcp-compose-off-snapshot 5`、`mcp-scope-gate 8`、`mcp-startup-budget 14`、`preset-bridge-connectstate 4`、`preset-session-bridge 4`、`debug-tool-registry 4`、`dsh-template-closure 1`、`cell-mcp-budget 26`、`cell-mcp-budget-scoped 7`，另 10 套 MCP/卫星/预检测试全 PASS。
- [x] 4.2 `openspec validate mcp-scope-hardening-after-archive --strict` = valid；`acp-harness-execute-rollout` 仍 valid。
- [ ] 4.3 下一片镜像上线后补真机：cell 以 `MCP_SCOPE_MODE=cell` 启动，删一个 preset 的 `mcpTools` 段，确认 shared 仍可调、私有被可读拒绝、回合不中断；注入 31 条私有声明确认丢的是档位最低者且日志点名。