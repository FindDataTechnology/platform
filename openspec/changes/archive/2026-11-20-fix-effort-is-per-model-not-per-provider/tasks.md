## 1. 闸门

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等真机。** 需次日两条日更轮真跑；2026-11-20 查 48h 日志仅 2026 行、几乎无轮次，0 次报错不构成证据
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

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
  - **2026-11-17 只读普查（部署已过 4 天，比「次日」覆盖更宽），结论：本平台范围内该类失败部署后为 0，但本项点名的
    那支舰队定位不到 ⇒ 判不了「那两条轮现在成功」，不勾。**
  - 读数：`fd-prod/platform-cf867946b-jpczp` 内 `/data/cells/*/data/data/fleets.db` 共 **18 份**（59 个 cell 目录里
    有库的那些）、`member_turn_events` **12,079 行**（覆盖 2026-10-27→11-16）；`status='failed'` 且报文含
    `does not support` / `effort` 的：**部署前 3 条 / 部署后 0 条**。3 条全在 cell `1da519d4c1c0bf89`
    （10-27 23:21Z、10-31 10:41Z、11-07 01:39Z，模型 `glm-5.3-flash`，报文均为
    `pi-ai provider "volces" model "glm-5.3-flash" does not support reasoning effort "high"`）。
  - **为什么不能算勾上**：本项写的是 `standard` 岗位的两条日更轮（`0 9 * * *`、`30 7 * * *`），失败报文里的模型是
    `cohere/north-mini-code:free`。实测：全 18 份库里 `error`/`detail` 对 `north-mini-code` **零命中**；
    `fleet_members.title` 无 `standard`/`标准`；`fleet_members.cadence` 无这两条排期表达式；平台级
    `/data/data/fleets.db` 只有 2 支试跑舰队。⇒ 那支舰队要么在别的实例、要么 cell 已被删，**没有分母可判**。
  - 处置建议：若能指认那支舰队（或其 cell 目录），把它的 `member_turn_events` 按同一口径再数一遍即可结案；
    若确认舰队已删，按「目标对象已不存在」结案并注明。
- [x] 4.4 `openspec validate fix-effort-is-per-model-not-per-provider --strict` 通过

## 归档豁免

归档豁免：2026-11-21 归档时任务正文未随实施回勾，未逐条复核；行为证据见归档提交 f731ba4e9
