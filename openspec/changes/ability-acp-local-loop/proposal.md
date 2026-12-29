# Change: ability-acp-local-loop

## Why

版本化 ability 的 JSON 路由/单测已各自通过，但还缺一条可在本机一键复跑、不触网的 ACP 真实回合闭环验证：证明 ability 挂载 → 提示词注入 → 网关凭证 mint → ACP 子进程 env → 流式回合完成 → 通道晋级后下一回合无感刷新 → 稳定版回滚，整条链路真实工作。线上验证受配额/网络影响不稳定，需要确定性的本地验收入口。

## What Changes

1. 新增可执行脚本 `scripts/ability-acp-local-loop.mjs`（只使用 127.0.0.1 临时目录与临时 SQLite，不读生产凭据、不触外网）：
   - 用 `openFacetDatabase({ file: <tmp>/packs.db })` + `createAbilityStore` 发布 `local-loop-ability` 1.0.0 与 1.1.0（含 skill 内容与 contract）。
   - 启动本地 stub HTTP 服务模拟 sub2api 网关（实现 `acp-credential-provider.js` 需要的登录用户查找与 key 铸造接口；按 provider 实际调用路径实现，token 用固定假值），配置 `SUB2API_BASE_URL` 指向 stub、`SUB2API_MINT_GROUP_ID_ACP`、`SUB2API_MINT_KEY`，调用真实 `createAcpCredentialProvider`（或 acp-chat 的 provider 入口）生成 env。
   - 启动真实 `AcpChatSession`（真实 child process 假 ACP agent 脚本，说标准 ACP JSON-RPC）：fake agent 在启动时把收到的 `ANTHROPIC_BASE_URL/AUTH_TOKEN/API_KEY/ANTHROPIC_MODEL` 写入文件，并在 `session/prompt` 时把收到的 prompt 文本原样作为回复文本流式返回。
   - 依次断言：首次回合（绑定 `[{ id: "local-loop-ability", range: "^1.0.0" }]`）返回 `done` 且回复包含 1.0.0 的 skill 内容、prompt 含挂载摘要；fake agent env 文件含 stub base URL 与 minted token/模型名；`getAbility`/mount 记录 digest 非空。
   - 调用 `store.setChannel({ channel: "stable", version: "1.1.0", actor: "local-loop" })`，**不重开会话** 再 runTurn：回复切换为 1.1.0 skill 内容、`contextMeta.abilityDigest` 变化且同一 mountId 复用；再回滚 stable 到 1.0.0 再 runTurn 验证回到 1.0.0。
   - 至少对 `claude-code` 与 `doubao-acp` 两个 harness 名各跑一轮（fake agent spawnSpec 只替换 command/args，保留 env/provider 合并逻辑）。
   - 支持 `--json` 输出机器可读摘要 `{ ok, checks: [...], digests: {...}, harnesses: [...] }`，失败非零退出并打印具体断言。
2. 新增回归测试 `test/ability-acp-local-loop.test.mjs`（`node --test`）执行脚本并断言 `ok===true`；无网络/无生产依赖。
3. 更新 `docs/ability-layer.md` 增加“本地闭环验证”章节，给出命令、覆盖路径与诚实边界（stub 网关 + 假 ACP agent 验证协议与接线，不替代真实模型质量/配额验证）。

## Non-goals

- 不调用真实 sub2api / 真实 LLM / 线上 Facet；不修改生产数据；
- 不改 `facet/acp-chat.js` 行为（除非脚本暴露出确定性缺陷，此时只做最小修复并补测试）。

## Impact

- 新增 `scripts/ability-acp-local-loop.mjs`、`test/ability-acp-local-loop.test.mjs`
- `docs/ability-layer.md`