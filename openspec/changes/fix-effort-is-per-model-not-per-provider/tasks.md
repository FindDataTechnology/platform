## 1. 闸门

- [x] 1.1 新增 `server/effort-gate.js`（纯函数 `declaredLevels` / `effectiveEffort` / `effortWasDropped`），未知能力一律判不支持——验证：`node --test scripts/test-effort-gate.mjs` 5/5
- [x] 1.2 `dsh-bridge.js` 的构造函数（initialize）、`setModel`、`restart` 三处下发前都过闸门，丢弃时打点名日志并显式清除——验证：单测「声明 false 的模型拿到 null 而非级别」+ 源码守卫「每个 `this.#effort =` 都经过 `#gateEffort(`」

## 2. profile 不再携带路由级级别

- [x] 2.1 删掉 `dsh-profile.js` 的 `p.reasoning = level` 投影，保留 `compat`——验证：`buildLlmProfile()` 返回里 `providers.volces.reasoning === undefined`
- [x] 2.2 生成的 YAML 内不再出现 `^\s+reasoning:`——验证：对 dump 出来的文本做正则断言
- [x] 2.3 自检里那条断言同样能红：`console.assert` → `check()` 抛错；注入路由级 `reasoning` 实测使 `scripts/test-dsh-profile-self-check.mjs` 变红（见 `fix-dsh-profile-self-check`）

## 3. 持久化按模型寻址

- [x] 3.1 写入改 `llm.effort.<provider>.<model>`（`modelEffortKey`）——验证：`persistEffort(provider, model, level)` 三个调用点全部带模型
- [x] 3.2 读取先新键、后旧键；旧键过闸门后迁移并清除，不兼容即清除（自愈）——验证：五个用例（新键命中 / 兄弟模型不继承 / 旧键迁移一次 / 旧键不兼容清除 / 目录变更后清自身行）
- [x] 3.3 `server.js` 启动恢复与 `switchModelTo` 的携带路径都复用 `resolvePersistedEffort`——验证：源码守卫「没有任何调用点按 provider 裸寻址」（注入 `llm.effort.${provider}` 实测变红）
- [x] 3.4 级别变化不再重写 profile（级别不走 profile 了，重写是死工作 + 写竞态）——验证：`switchEffortToInner` / `switchModelTo` 内已无 `writeLlmProfile()`

## 4. 回归与上线

- [x] 4.1 `scripts/test-llm-client-family-table.mjs` 3/3、`scripts/test-worker-pool.mjs` 28/28、`scripts/test-fleet-carrier.mjs` 15/15 全绿
- [x] 4.2 出片并上线：快照 `ae35b44`（源 paas `af210de30`），ccr digest `sha256:835ed4f`（与 hkccr 同 digest）；四处引用同片（platform / platform-demo / agent-runner-serving / agent-runner-c）；pod 内实证 `effort-gate`=2、`#gateEffort(`=4、`lib/retry-policy.js` 在位、`resolvePersistedEffort`=2、`node dsh-profile.js` **exit 0**；目标 cell `2b043ce050ca134c` 的 profile 05:56Z 重建后路由级 `reasoning:` 归零
- [ ] 4.3 次日观察 `standard` 那两条日更轮：不再出现 `does not support reasoning effort`
- [x] 4.4 `openspec validate fix-effort-is-per-model-not-per-provider --strict` 通过
