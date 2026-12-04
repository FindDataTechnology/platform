# Tasks

## 1. Applied 台账（前置，其余依赖它）

- [x] 1.1 新增 `paas/lib/applied-ledger.js`：记录形状 `{harness, kind, path, hash, marker, packId, version}`；读写 API（`list(filters)` / `record(entry)` / `drop(key)` / `hashOf(bytes)`）。零依赖、网关与 CLI 均可 import。
- [x] 1.2 单写者 + 原子写 + last-good：`filelock` 互斥、临时文件 rename、变更前复制 `applied.json.lastgood`、读失败回退 lastgood 且**不以空台账覆盖**。文件落 `~/.facet/applied.json`（0600）。
- [x] 1.3 撤回原语 `retract(entry)`：按 `hash` 核对当前内容，一致则删区块/目录，不一致返回「需确认」而**不删**；无台账记录的片段绝不删。
- [x] 1.4 单元测试（`node --test`）：并发写不互相覆盖、损坏回退 lastgood、被改区块先警告、无记录字节不删、多写面记录不互相冲掉。
- [x] 1.5 只读读面：按 `harness`/`kind`/`packId` 列出记录 + 摘要；不携带凭据明文。

## 2. catalog 落点扩字段

- [x] 2.1 `lib/harness-catalog.json` 的 `install` facet 加可选 `commandsDir` / `rulesDir` / `subagentsDir` / `instructionsFile`；**只对已核实真实落点的 harness 填值**（先做 claude-code / codex / opencode / gemini-cli 四个有把握的，其余缺省）。
- [x] 2.2 `lib/harness-catalog.js` 的 `validateHarnessCatalog` 扩充：新字段非空须为合法路径串；未声明即视为该 harness 不支持该模块。
- [x] 2.3 catalog 单元测试：声明了落点的 harness 通过；非法路径被拒不崩；未声明字段不报错。

## 3. manifest 四类模块

- [x] 3.1 `lib/pack-manifest.js` 新增四类模块校验：形状（见 design D5）、条数上限（`maxInstructions` 等 policy ceiling）、引用只指向同 pack skills / 已注册 MCP。publish 与 install 两处共用同一校验函数。
- [x] 3.2 未知键、未声明技能引用、未注册 MCP 引用、夹带可执行/enva/凭据字段——逐条拒绝并指名条目。
- [x] 3.3 **拒绝 `hooks` / `envVars` 章节**，给出信任边界理由。
- [x] 3.4 缺失全部四类模块时行为逐字节不变（回归测试：老 manifest 校验/安装/卸载输出不变）。
- [x] 3.5 草稿（`pack_drafts` / 草稿 API）承载四类模块：读写、发布冻结进 manifest。

## 4. facet CLI 写入与撤回

- [x] 4.1 `facet install` 在 skills 之后按 catalog 落点写四类模块：区块类用 `<!-- facet:<kind>:begin/end -->` 托管区块，幂等；每次写入登记台账。
- [x] 4.2 skills 写入后补台账记录（path + 聚合 hash）。
- [x] 4.3 未声明落点的模块：安装报告如实标「该 harness 不支持 <kind>」并跳过，绝不猜路径。
- [x] 4.4 新 `facet uninstall <packRef> --target <t>`：读台账 → 逐条 `retract` → 清条目；MCP 配置不删；被改区块先警告需确认。
- [x] 4.5 `facet update` 按台账记录解析来源（base + version），不再回落市场默认基址。
- [x] 4.6 CLI 测试（`node --test`，隔离 `FACET_APPLIED_PATH` 指向临时文件）：安装→台账→撤回往返；区块外字节不变；被改区块警告；不支持模块跳过。

## 5. 永忆合流

- [x] 5.1 `fd-memory/src/connect/import/deliver.ts` 改用共享台账（若 `~/.facet` 不可用则回退自有 pending，保持独立可用）；保留 `<!-- yongyi:memory:begin/end -->` 标记不变。
- [x] 5.2 测试：facet 与永忆写同一指令文件的两个区块 → 两个区块并存，任一方撤回只动自己，另一方与区块外逐字节不变。

## 6. hosted 执行面物化（harness-adapter）

- [x] 6.1 `agent-runner` composition 在既有 persona/skills/MCP/workspace 之后，按 catalog 落点物化四类模块；dsh 默认路径不变。
- [x] 6.2 无落点模块：recorded warning 指名，绝不静默丢弃、绝不猜路径。
- [x] 6.3 契约测试：ACP harness 带一个 command + 一个 rule 物化到声明落点；无 subagents 落点时 subagent 降级并记警告。

## 7. 验证装置（真数据，不是绿测试）

- [ ] 7.1 对每个声明了落点的 harness 跑真实 turn：装一个带 instructions/commands/rules/subagents 的公开 pack，在该 harness 里确认模块真实可读（命令可 `/name` 调用、规则被读到、子代理可选）。复用 `unify-harness-capability-domain` 的 双读数 rig 思路。
- [ ] 7.2 撤回真实 turn：撤回后该 harness 文件逐字节回到装入前（`hash` 对照），用户自有内容与 MCP 配置仍在。
- [x] 7.3 反例自证：装一个带 `hooks` 的 pack 必须被拒；装到无 commands 落点的 harness 时 commands 必须如实跳过。

## 8. 验收与归档

- [x] 8.1 `openspec validate harness-library-modules --strict` 绿；本地只跑受影响单文件红绿 + `check-locales`（若涉文案）+ 相关 `node --test`，全量交 GitHub CI。
- [x] 8.2 `applied.json` 回填路径在真实旧 `installed.json` 上跑一次，确认回填记录 `origin: backfilled`、不可回填项如实标来源未知。
- [ ] 8.3 sync delta 进 `openspec/specs/`（`harness-library-applied-ledger`、`harness-library-modules` 新建；`facet-editor-cli`、`pack-authoring`、`harness-adapter` 更新），随后归档。

## Workflow follow-up

- 本 change 依赖 `unify-harness-capability-domain` 的 catalog 已落地（`lib/harness-catalog.json` 存在即满足）；两者不抢同一 spec。
- 归档前跑 `openspec validate harness-library-modules --strict`。

## Evidence (2026-12-04)

- Tests green (`node --test`): `lib/applied-ledger.test.js` (9), `lib/harness-catalog.test.js`, `lib/harness-catalog-modules.test.js` (5), `lib/pack-modules.test.js`, `agent-runner/test/modules.test.mjs` (3), `scripts/test-applied-ledger-backfill.mjs` (4), `scripts/test-facet-cli-modules.mjs` (4), `scripts/test-facet-docs-facts.mjs`, `scripts/test-pack-draft-modules-roundtrip.mjs`, `scripts/test-builder-author-bridges.mjs` (5).
- 3.5 server-side gap closed: `server/pack-author.js#manifestToDraftFields` now projects the four module arrays into draft entries (abs-ent), covered by the new bridge test.
- 5.1/5.2 live in the `fd-memory` repo (`src/connect/import/deliver.ts` writes the shared ledger; `src/test/shared-ledger.test.ts`) — outside this repo's tree, integrated as designed.
- 7.1/7.2 (real harness turns + byte-exact retract on real harnesses) and 8.3 (sync + archive) remain: they need live harness installs and the archive step, not runnable in this worktree.
