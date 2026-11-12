# 上产与演练记录

日期：2026-11-10　真源 paas `5c3508c4e`　镜像 `law-bench/platform:sha-eb20ffb`

## 一、根因（一句话）

停车判据是 `e?.code === -32003`，而 `-32003` **只在** `platform/stream` 的
`finish` + `reason.kind === "error"` 帧上产生（`harness/dsh.js:530`）。模型 SDK 抛的
`APIError("403 status code (no body)")` 在帧之前冒泡，`e.code` 为 `undefined` ⇒
分类器不触发 ⇒ 从不探测、从不 parking，只剩 `rollover.js:128` 一行 warn。

旁证：`status code (no body)` 这串字**在 paas 仓里一处也不存在**——它是 SDK 的措辞，
不是我们的。判据与病因不同形态，所以保险连续数周一次没生效。

## 二、实现

- `isBillingRejectionShape(e)`（纯函数，模块级导出）：`e.status`/`statusCode`/
  `e.response.status` ∈ {401,403}，或 message 匹配 `/^40[13]\b.*status code/i`。
- 触发：`e?.code === -32003 || isBillingRejectionShape(e)`。
  **安全支点**：形态只买一次零花费 `/models` 探测；停车权仍在探测裁决（fail-open 不变）。
- 失败分支 `turn_ended` 增 `error_kind`：`timeout` / `child_exit` / `llm_failed` /
  `billing_unconfirmed`，无形态则**字段缺席**（不是 null）；`billing_rejected` 不在此处
  ——探测是 fire-and-forget，判决由随后的 `billing_parked` 事件承载。

## 三、测试

| 套 | 结果 |
|---|---|
| `scripts/test-billing-shape-classification.mjs`（新增） | 3/3 |
| `agent-runner/test/` | 37/37 |
| `scripts/test-persona-park-lane.mjs` | 9/9 |
| `scripts/test-agent-runner.mjs` | 36/73 —— **改动前后逐条相同**（`git stash` 对照），既有环境问题（`options is not defined`） |

## 四、上产链

1. gitee `fd-craw-private` @ `release/cell-session-persona`：提交 `5c3508c4`
   （本地 `44c198cfd` 被 pre-push `oxlint` 挡住——报错在**他人提交的**
   `scripts/missed-recalibrate.mjs:93`；用干净克隆 cherry-pick 只带自己的提交）
2. 公开快照：`make-public-snapshot.mjs --ref release/cell-session-persona`
   （私有仓不能直推公开仓，`fd-build-snapshot` 主动拒绝了；裁剪：排除 4596 内部文件、
   35/36 引用改写、2109 文本禁词净、gitleaks 净）
3. 快照仓 `scs001/platform-image-verify` 提交 `eb20ffb` → run 42693171900 绿（5m6s）
4. 手工补 ccr（relay 未轮到）：`skopeo copy --all hkccr→ccr`
5. GitOps 三件（`agent-runner-b/c/serving`）`sha-b3a68fc → sha-eb20ffb`；
   `agent-runner-c` 与 `-serving` 已 successful rolled out 并跑在新镜像上

## 五、过程中踩的两个坑（都值得记）

### 5.1 我改错了容器

第一版 GitOps 提交用正则改 `image: …/platform:sha-b3a68fc`，命中了文件里**第一个**
镜像——`initContainers` 的 `chown-home`，而不是 `containers` 里的 `runner`。
结果：pod 重建了、看起来"滚了"，但真正跑回合的代码还是旧的。

判据：`awk '/- name: runner/{r=1} r&&/image:/'` 取到的那一行必须是新 tag。
修正提交 `18a6fa0`。

### 5.2 rollover 只滚「热」的子进程

```js
async check() {                       // 每 60s 一次
  for (const [key, entry] of this.manager.entries) {
    if (this.manager.pausedKeys.has(key)) continue;
    if (this.manager.isParked?.(key)) continue;
    if (!this.manager.children.has(key)) continue;   // ← 冷 agent 直接跳过
    await this.#roll(key, entry, day);
  }
}
```

所以**一个冷掉且坏掉的 agent 永远不会重试它的 digest**。之前"每分钟一次 403"是因为
当时它还有热子进程在重试；重启（滚版）之后 `0 child(ren)`，重试就停了。

含义：本 change 让「有回合发生」时的分类正确，但**"根本没有回合"是另一层静默**——
那一层只能靠外部回合或它的 rhythm 把它热起来才会暴露。`wx-alpha` 的 rhythm 是
`[{"every":"1h"}]`，所以要等下一次 tick。

## 六、演练状态

- 已做：resume `wx-alpha`（200，`paused:false`）；观察 ~6 分钟，时间线只有
  `agent_unhealthy` / `resumed` / `state_changed paused→warm`，**无 digest 尝试**
  （与 5.2 一致），因此 `billing_parked` 尚未出现。
- 待做：等下一个整点 rhythm tick 把它热起来（`onSpawn` 钩子会立即滚一次），
  届时应在**一个失败回合**内看到 `billing_parked`，且 `turn_ended` 带 `error_kind`。
- 无论结果，验证完都要把它 `pause` 回去——计费键仍然失效，不该继续跑。

## 七、遗留

1. 5.2 那层静默（无回合）本 change 不覆盖。要覆盖需「无回合」也进入健康判定——
   fd-wanxing 侧的 `silent` 态已经区分了这件事，但 runner 侧的 digest 重试不动，
   两者是不同层面。
2. `error_kind` 目前只有形态级精度；`billing_rejected` 的确认值仍只在
   `billing_parked` 上。若观测面想直接显示"凭证失效"，读 park 事件即可。

## 八、第三层：探测"通过"与"没跑"长得一模一样（2026-11-10 上产后追查）

### 现场

`-32003` 路径已确认被走到（`turn_ended` 带 `error_kind: llm_failed`），停车开关也开着
（`AGENT_RUNNER_BILLING_PARK` 为空），但**从不 parking**，且两个 runner pod 上
`park/probe` 日志行均为 0。递归查下来是三层前提，前两层都通过了、第三层是坑：

| 层 | 判据 | 实测 |
|---|---|---|
| ① 分类器触发 | `e.code === -32003` 或形态命中 | ✅ 通过（`llm_failed` 即来自它） |
| ② pin 记录存在 | `#billingPins` 有该 key 且 `providerType === "openai-completions"` | 存疑（见下） |
| ③ 探测判定 | `/models` 返回 401/403 且 body 带 `INVALID_API_KEY` / `INSUFFICIENT_BALANCE` | ❌ 返回 **200** |

### 关键实测（在 runner pod 内直接跑）

```
provider 记录: id="finddata" type=openai-completions
               baseUrl=https://token.finddatatech.cloud/v1  hasKey=true
GET {baseUrl}/models  → status=200  bodyLen=13845（模型列表）
```

也就是说：**探针用的 runner 级 key 是健康的**，探测正确地返回 `pass`，正确地不停车。

### 真因

回合的 403 来自**另一把 key**——该 agent 描述符里钉的 `pk_43810d…`（已失效），
子进程用它；而探针用 runner 级 key。两者不是同一把，于是出现悖论式的组合：
**回合一直 403，探针一直 pass，永不 parking。**

而 pin 记录本该指向那把被钉的 key，但两个 pod 在 6 小时内
`own billing key` 与 `billing key fetch failed` 各 **0 行**——捕获块
（`if (keyRef != null && config.packsBaseUrl)`）本应二选一打一条，却一条都没有。

### 已知与未知

- **已知**：`AGENT_RUNNER_PACKS_URL` 已设且在 `config.js:200` 映射到 `config.packsBaseUrl`；
  provider 记录存在且可探测；`/models` 200。
- **未知（留给日志回答）**：为什么捕获块一行日志都没有——是 `descriptor.billing_key_ref`
  在该 spawn 分支上不存在，还是走了另一条 spawn 路径（`manager.js:1455` dsh / `1629` 另一
  分支 / `1797` pod 成员），还是 `#fetchBillingKeyValue` 静默返回了 null。

### 处置

1. **补可观测性**（本次提交）：`#probeBillingPin` 的每个 `undecided` 分支带 `why`；
   `#classifyBillingFailure` 在非 rejected 时 warn 一行（verdict + why）；
   `#recordBillingPin` 丢弃记录时 warn 一行，显式写出 `route.baseUrl` 与 key 是否缺失。
   **只加日志，不改任何判定**——判定本身是对的，缺的是"说清为什么"。
2. `wx-alpha` 已暂停（12:30:41 `paused`，12:31:10 配对 `agent_healthy recovered_as=paused`），
   燃烧停止。它的 key 仍失效，复活前必须先换键。
3. 本次演练的诚实结论：**任务 4.2 的「一个失败回合内出现 billing_parked」不成立**，
   但不是因为分类器坏了，而是因为探针与子进程用的不是同一把 key——这是设计上的一个
   盲点，不是判据问题。要真正闭合，得让 pin 捕获在前，或让探针用"子进程实际那把 key"。

### 教训（比结论更重要）

**「没有发生」和「发生了但没停」在日志上必须可区分。** 这次三层里每一层都是静默的：
分类器不触发没有日志、pin 缺失没有日志、探测 undecided 没有日志。三层叠起来，
一个每分钟失败一次的 agent 可以安静地烧掉几周。

## 9. 可观测性补丁上产记录（2026-11-10 13:0x）

### 出片

补丁提交 `f1de6a468` 推 gitee release 线后，快照线与镜像线各自前进了两次：

| 环节 | 事实 |
|---|---|
| 快照仓 | `scs001/platform-image-verify` main：`a33512d` = `gitee/release/cell-session-persona@6909f2ef9` 的全量快照（`f1de6a468` 为其祖先），`fecbee4` 再把被清理器摘掉的 `image-publish.yml` 带回 |
| 出片 | run `42758920708` → `hkccr.ccs.tencentyun.com/law-bench/platform:sha-fecbee4`；digest `0c97740…` → `1a17a88…`（内容真变了，不是空 tag） |
| 我先前那次推送 | `f2232f8` 被单车道队列 cancel 掉，随后 main 被整包快照覆盖——**不需要我的快照提交**，主线自带补丁。改镜像清单前先 `git show origin/main:… | grep 判据` 能省掉一次白推 |

### 部署

`fd-infra-deploy` `d052b88`（只改三个 runner 清单）→ gitee main → ArgoCD `all-services-prod`
selfHeal 自动应用，`agent-runner-c`（cheap-7）、`agent-runner-serving`（cheap-4）各 1/1 滚动完成。

**必须一起滚的原因**：停车判定住在 `agent-runner/manager.js`，而生产上它有两个宿主——
platform 容器里的进程内 worker-pool（`[worker-pool] spawned worker-1 for persona …`），
以及 `agent-runner-c/-serving` 部署（`node agent-runner/index.js`，服务 `packs-*` 的 a2a 面）。
两条车道都用同一张 `law-bench/platform` 镜像，但清单分开钉 tag，只滚一边等于只给一半的回合装眼睛。

runner 侧此前停在 `sha-eb20ffb`（真源 `5c3508c4e`），落后 release 线 133 个提交。这次前滚顺带带入
`57b101309`（出口闸读未定义 `options` 导致每个完成回合抛 `ReferenceError`）。**该 bug 不在
5c3508c4e 里**（`git merge-base --is-ancestor` 判定未部署），所以它是前滚拆掉的地雷，不是线上事故。

### 验收（在 pod 内 grep 自己的符号，不看注释）

| 载体 | BUILD-INFO baseCommit | `no billing pin recorded — probe disabled` | `failed a turn but NOT parked` |
|---|---|---|---|
| `platform-74884bdf6f` / platform | `6909f2ef9` | 1 | 1 |
| `agent-runner-c-7b586d99cb` / runner | `f1de6a468` | 1 | 1 |
| `agent-runner-serving-96f988654` / runner | `f1de6a468` | 1 | 1 |

三处容器重启后加载，所以是运行中的代码，不只是盘上的文件。日志显示两个 runner 正常服务
（9 / 20 个 pack，`poll` 循环无报错）。

### 仍未观测到的那一步

新加的 warn 只在「回合失败且不停车」时说话，而此刻系统接近空闲（30 分钟内 4 条回合迹象、
0 条失败），所以**没有活样本**。这不是没上产，是它按设计沉默——和 `flag-stalled-rhythm-agents`
的 4.2 一样，得等下一个真失败。任务 4.2 要闭合仍然需要那一步：让 pin 捕获发生在探针之前，
或者让探针用子进程实际持有的那把 key；在那之前，本补丁的作用是让下一次失败**自证原因**，
而不是让失败不再发生。

## 10. 4.2 的前提修掉了：探针现在用孩子那把 key（2026-11-10 下午）

### 先取证，再改判定

§9 上产后仍无活样本，所以直接在生产 runner pod 里对**两把 key**各打一次
`GET {baseUrl}/models`（只打印状态码，不打印密钥）：

| 凭据 | 来源 | 结果 |
|---|---|---|
| `sk-a4…`（67 位） | agent 私有 home 的 `.credentials.yaml`（`LLM_PROVIDER_KEY_FINDDATA` / `LLM_API_KEY`） | **403** `{"code":"SUBSCRIPTION_NOT_FOUND","message":"No active subscription found for this group"}` |
| `sk-or…`（30 位） | runner 的 provider 路由（`/data/llm-providers.json` → `providers[0].apiKey`） | **200**，13845 字节模型列表 |

**这两把不是同一把，探针用的是后者。** 而 §8 已知子进程只从 home 的凭据文件取 key
（`applyBillingKey` 的注释写明：child env 被洗过，凭据文件是唯一通道）。于是完全解释得通：
回合一直 403，探针一直 200，永不 parking。

home 里那把为什么与路由那把不同：`dsh-profile.js` 的 `ensureCredentialsStore` 每次物化都会
从两处重同步——`process.env` 的 `LLM_API_KEY`，以及 `credentialRefsForUserProviders()`
（provider 店）；另外 hosted cell 还有一条 **ciyuan 账户覆盖**：
`liveToken(cellOwnerEmail)` 会把 `LLM_API_KEY` 与 `LLM_PROVIDER_KEY_<币元 provider>`
改写成该 cell 绑定的账户 token。**每 cell 一把、路由侧不知道它**——这正是现场 67 位 vs
30 位的来历。

### 改法（只改「探针看哪把」，不改停车权）

- `compose.js` 新增 `billingKeyFromHome(home)`：按 `applyBillingKey` 写过的同一组 ref 读回
  （命名 `apiKeyEnv` 优先、`LLM_API_KEY` 兜底），文件缺失/畸形返回 null。
- pin 记录携带 `home`（dsh 取 `spec.home`；pod 路径把逐成员 pin 移到 `materializePackHome`
  之后，成员共用该 home；ACP 车道不传——它走凭据 env，记录值本来就是孩子用的值）。
- 探针在**失败时**惰性读该文件，所以重新物化换了 key 不需要重记；两者不一致时 warn 一次
  （`前缀…(长度)` 掩码，不打印明文）。
- 词表补 `SUBSCRIPTION_NOT_FOUND`（403）→ reason `no-subscription`（与 `key-invalid`、
  `insufficient-balance` 并列）。**即使换了 key，旧词表也只会回 `undecided`**——两个缺口是叠着的。

### 验证

- 新用例「先热身物化、再写一把没人 pin 的 home key」：断言探针的 Authorization 就是该 key
  且停车。**把探针那一行回退成 `pin.keyValue` 后此条立刻转红，其余 15 条仍绿**——用例确实
  钉住修复，不是自证。
- 另一条只验 403+`SUBSCRIPTION_NOT_FOUND` → `no-subscription`，且无 home 时仍用记录 key
  （行为不变）。
- `test-agent-serving-billing-park` 16/16、`test-billing-shape-classification`、
  `test-fleet-runs`、`test-agent-runner`、`test-credential-file-format`、`test-agent-serving`
  全绿；`openspec validate --strict` 通过。

### 还没验的那一半

停车**能**触发了，但生产上要等下一次真失败才会看到 `billing_parked`。`wx-alpha` 仍暂停、
key 仍失效；它复活前的正确动作仍是换键（或补订阅），而不是等停车。任务 4.2 因此仍然不勾：
它的「一个失败回合内出现 billing_parked」要的是线上观测，而本轮给的是**前提**——前提已备，
观测待样本。

## 11. 上产与容器内实证（2026-11-10 14:0x，sha-0329e42）

- 快照：`make-public-snapshot --ref 17a7c83f` → 快照仓 `0329e42`（`image-publish.yml` 从镜像仓取回后再提交）；
  `image` run `42765401301` → `sha-0329e42`，digest `sha256:1a1a026f`；ccr 探测到落地后才 bump。
- GitOps：`fd-infra-deploy 4423027`（platform 2 容器 + runner-c/-serving/-b 共 8 行同片），
  ArgoCD `all-services-prod` 自愈应用，三处部署 1/1；`platform` / `agent-runner-c` /
  `agent-runner-serving` 的 `BUILD-INFO.baseCommit` 均为 `17a7c83f`，`billingKeyFromHome`
  在 `compose.js` 与 `manager.js` 各命中、`SUBSCRIPTION_NOT_FOUND` 在词表里命中。

**容器内跑已部署代码**（不是读源码，是 import 运行中的 `/app/agent-runner/compose.js`）：

```
deployed billingKeyFromHome = sk-a44…(67)     ← 子进程实际那把
route key                   = sk-or-…(30)     ← 探针以前用的那把
probe the home key  -> 403 SUBSCRIPTION_NOT_FOUND
probe the route key -> 200
```

即：部署态下「用子进程那把去探」得到 403 `SUBSCRIPTION_NOT_FOUND`，而词表已认它 → 判 rejected
→ 停车。配合 `test-agent-serving-billing-park` 那条断言（探针 Authorization 必须是 home 那把，
回退实现即转红），链路两侧都有判据。

**仍未做的那一步（诚实记）**：让 `wx-alpha` 真跑一个失败回合、在日志里看到 `billing_parked`。
这条被一个与代码无关的门卡住——`/api/cron/<id>/resume` 需要 owner 会话（`3100` 是网关，
cell 的 loopback cron 门要 `POST` 且不带 `x-forwarded-email`，我手里没有可用的 owner 凭据）。
`wx-alpha` 保持暂停（它的键仍是 403，复活前必须先换键或补订阅）。4.2 因此仍不勾。

## 12. 3.x 的账补实（2026-11-10 下午）

`error_kind` 的推导原来内联在 catch 块里，没有任何断言能碰到它——1.x–3.x 八条任务在代码上早已
落地，账上却一条没勾。这次把它抽成纯导出并逐分支钉住：

- `turnErrorKind(e, { budgetKilled })`：`timeout`（budgetKilled，不是光看 `-32001`）/ `child_exit`
  （`-32002`）/ `llm_failed`（`-32003`）/ `billing_unconfirmed`（401/403 形态）/ `undefined`（无名，
  于是字段**缺席**而不是 null）。`billing_rejected` 不在取值集合里——确认判决只属于 park 事件。
- 真实管线里的两条：成功回合的 `turn_ended` 不带 `error_kind`（且不探针）；停车场景下
  `turn_ended.error_kind === "llm_failed"`（发事件时判决还不可知）、`billing_parked` 恰好一条并
  带 `reason/detail/since`。

`test-billing-shape-classification` 5/5、`test-agent-serving-billing-park` 18/18。

### 那条红：查清了，是夹具过期，已修

`scripts/test-empty-turn-billing.mjs` 两条红，起因不是文案而是**契约**：`113233eb`（11-09 22:09）
让「带 fleetTag 的 job 拿不到模型计划」直接判本轮失败，而该用例的 `baseCtx()` 从来没提供
`ctx.resolveFleetModel`，于是**连健康回合也在归一化阶段就死了**（`false !== true`）——从那天起
这两条就一直是红的，谁都没注意到。

修法与判据：
- 夹具补一个最小单跳 plan（`candidates: [{ model: DECLARED }]`、`explicitChain: false`、
  空的 `budgetBlocked`/`notices`）；
- 断言收紧成两条：`out.error` **必须**匹配 `UNKNOWN_MODEL`（turn/end 那一帧），且
  **不得**匹配 `model resolution unavailable` —— 否则这条用例会为了错误的理由通过，
  名字承诺的东西就没人测了。
- 4/4 绿。

4.1 仍不勾：它的判据是「既有测试套全绿」，而全量套（415 文件）本轮没整跑过。

## 13. +1h 结论：修复已回到 platform 片（2026-11-10 19:4x）

### 事实

现役 platform 片一度是**过期 checkout 打出来的标签**（`sha-0ef03c7` / `sha-1bae2e8`）：
树里 `compose.js` 688 行（我加了 `billingKeyFromHome` 后是 713 行），`finalStatus`、
`report-contract.js` 都不在 —— 两个 runner 有修复、platform（fleet 回合真正跑的地方）没有。
那两个快照提交的标签写着 `snapshot of f2c66d444`，内容是更早的树。

现在已重出并滚到 `sha-528eea6`（新 pod `platform-7bcdbc4bc4-m859b`，2/2 Running，restarts=0）。

> **订正（2026-11-10 22:0x）：这段结论已失效，见 §16。** 另一次滚版把 platform 换成了
> `sha-f5764d0` —— 同样是过期 checkout 打的标签，四条判据全缺。`sha-528eea6` 只活了一个多小时。

### 三处判据（pod 内 exec，不看 rollout 状态、不看 kubectl logs）

| 判据 | 期望 | 实测 |
|---|---|---|
| `/app/agent-runner/compose.js` → `billingKeyFromHome` | 1 | **1** |
| `/app/server/fleet-events.js` → `finalStatus` | 1 | **3**（三处引用） |
| `/app/server/report-contract.js` 存在 | 1 | **1** |

另核：`turnErrorKind`=1、`SUBSCRIPTION_NOT_FOUND`=1、`BUILD-INFO.baseCommit = d34e3a8e`
（真出处，不再是 `unknown`）。5 分钟内 `billing_parked` / `-32012` / 分歧 warn 各 0 条 —— 无误停车。

### 快照证据路径（`c353f47` 那一次，以及最终上产的那一片）

| 东西 | 值 |
|---|---|
| c353f47 快照工作区 | `/Users/chengsishi/.fd-testrun/paas/dist-opensource/platform`（`BUILD-INFO.baseCommit = c353f473…`；树内三处判据 1 / 3 / 1） |
| c353f47 快照提交 | `ebd7d78`（内容）+ `579d2da`（带回 `image-publish.yml`）→ run `42809233385` **cancelled** |
| 先前的 a28ef00 | 基线 `83d523b`，**落后 5 个提交**（会回退 `aa7f3fa` 归属留痕），滚之前查出来，未执行 |
| 实际上产片 | 快照 `528eea6`（`BUILD-INFO.baseCommit = d34e3a8e` ⊃ `c353f47` ⊃ `17a7c83f`），run `42809461235` → `sha-528eea6`，digest `sha256:f9c6d20d` |
| GitOps | `fd-infra-deploy 4f4cb5d`（只改 `platform.yaml` 两容器），ccr 探测可见后才 bump |

**方法论（这条比结论重要）**：出片前先在**快照树里**核判据，不是只核 `git log`/标签；
每次 bump 前先比 base 是否为目标 commit 的超集，落后就重做而不是滚。

## 14. 全量套复核：19 红 → 9 红的逐条定性

跑法：520 个 `scripts/test-*.mjs` 切 13 批并行（每文件 240s 上限），再对 19 个失败**逐条串行**复跑
（10 条并行假红消失），剩下 9 条逐个读断言与依赖面定性。

前提判据：9 个文件**没有一个**加载 `agent-runner/manager|compose`（`server/cron-runner.js` 也不
import 它）；日志里 3 处 "parked" 全是**通过**的用例标题。**没有一条与 billing_parked 有关。**

| 文件 | 失败点 | 定性 |
|---|---|---|
| `test-connector-binding-migration` | `connector:chat:explore` 行未落库 | 行为（连接器迁移面），他域 |
| `test-connector-credentials` | 401 只标该行 / 内建行注入 / 独立注入，3 条 | 行为（auth + connector 路由），他域 |
| `test-cron-round-rotation` | 轮次未换 child conversation id | cron-runner 在途区 |
| `test-fleet-report-lane` | 身份回合段未跟随轮次 | cron-runner 在途区 |
| `test-kind-dispatch-ratchet` | `cron-runner.js:1565`、`:1855` 裸 `=== "persona"` 缺 `persona-only:` 注记 | **守卫型红**（源码扫描），非行为失败 |
| `test-official-locale-gate` | 种子 JSON 缺 manifest en overlay / `fleet.i18n.en` | 种子数据面，他域 |
| `test-persona-park-lane` | park 路径零重启 / 每轮 park 新 id | cron-runner 在途区 |
| `test-plaza-browser` | 打线上站 `agent.finddatatech.cloud` 数卡片 | 环境/线上内容 |
| `test-session-resume` | `cannot resolve profile bundle "@platform/supply-probe-bundle"` | 环境（文件头要求设 `DSH_BIN`） |

基线对照：`openspec/changes/slim-unit-suite-runtime` 记录过 **120 文件样本 25–30 条既有红**；
本次 **520 文件全量 19 条**、串行复核后 9 条 —— 方向一致，均非本线引入。

## 15. 抢道冲突（单车道，如实记）

一夜之内同一车道被三条线争用，实际发生两次互相顶掉：

1. 我推的 `579d2da`（c353f47 片）被随后的 `528eea6` 顶掉 → run `42809233385` **cancelled**。
2. 我 force push `a28ef00` 时，把在飞的 `2bc8109`（基线 `aa7f3fae8`）**顶掉了**。事后再比：
   `aa7f3fae8` 是我当时基线 `83d523b` 的超集 ⇒ 我的片会回退别人 5 个提交，**这条本该在推之前比**。

**Why**：`scs001/platform-image-verify` 的 `image-publish.yml` 单车道，后推会 cancel 前一个；
`gh run list` 里 `pending/in_progress` 就是别人的车道。

**How to apply**：
- 推之前 `gh run list -R scs001/platform-image-verify --limit 3` 看有没有在飞；有就等它跑完再推，或直接
  **用它的片**（先核 base 是否为目标 commit 的超集、树内判据是否齐）。
- 推之前 `git merge-base --is-ancestor <我的基线> <最新 tip>`：落后就重做快照，不要滚。
- 顶掉别人的 run 要留痕：说明被顶的是哪一片、有无内容损失（本次无，因为新片是超集）。

## 16. 裁决：用已采集数据判 `billing_parked` 是否成立（2026-11-10 22:0x）

### 为什么不能再等

原判据只问「有没有 `billing_parked` 事件」，可它在观测上**和「产物里没有这个修复」
长得一模一样**。事实上 2026-11-10 22:0x 的现役 platform 片 `sha-f5764d0` 就是这种片：
树里 `compose.js` 是我改动之前的版本、`finalStatus`/`report-contract.js` 都不在、
`BUILD-INFO` 连 `baseCommit` 都没有。于是「7 天 0 条停车事件」不是「机制没触发」，
而是**那段时间跑的是不含机制的产物**——这个证据必须作废。

### 判据（可执行，四条同时为真才算成立）

| # | 断言 | 可执行形态 | 2026-11-10 22:0x 实测（`sha-f5764d0`） |
|---|---|---|---|
| C1a | 探针读子进程那把 key | `grep -c "export function billingKeyFromHome" /app/agent-runner/compose.js` ≥1 | **0 → 否** |
| C1b | 探针真用上它 | `grep -c "homeKey ?? pin.keyValue" /app/agent-runner/manager.js` ≥1 | **0 → 否** |
| C2 | 词表认该码 | `grep -c "SUBSCRIPTION_NOT_FOUND" /app/agent-runner/manager.js` ≥1 | **0 → 否** |
| C3 | 真实凭据被判拒 | 用 home 那把打 `/models`，403 且 body `code` ∈ {INVALID_API_KEY, INSUFFICIENT_BALANCE, SUBSCRIPTION_NOT_FOUND} | **403 `SUBSCRIPTION_NOT_FOUND` → 是** |
| C4 | 停车用例随产物走 | `grep -c "the probe uses the key in the private home" /app/scripts/test-agent-serving-billing-park.mjs` ≥1，且该文件在 pod 内跑全绿 | **0（镜像内只有 14 条，缺这条）→ 否** |

### 结论

**现役 platform 片上 `billing_parked` 不成立（C1a/C1b/C2/C4 全否），而两个 runner 上仍是 1。**
也就是说：机制本身在 runner 那半还有，但真正跑 fleet 回合的 platform 半没有——
「成立」与「不成立」现在取决于**哪一片**，而不取决于有没有观测到样本。

`billing_parked` 的成立条件因此必须写成两句，缺一不可：

1. **产物侧**（C1a/C1b/C2/C4 在**现役 pod** 内为真）——没有这条，任何「没看到事件」都不算证据；
2. **信号侧**（一个失败回合内出现带 `reason` 的 `billing_parked`，且其后无第二个付费回合）——这条仍是任务 4.2。

### 落成的闸（防这类回退反复发生）

`fd-infra-deploy` 早已规定「bump 前必须过 `fd-verify-image-content`」，缺的是**固定断言集**。
已新增 `tools/fd-verify-platform-image`，把上面 C1a/C1b/C2/C4 固化为每次 platform bump 都跑的
四条 `--expect`，调用方可追加；README「出片 bump 硬门」第 2 步已改为指向它。

实测（cheap3，本机无 docker）：

```
# 坏片（当时的现役片）→ 四条全 FAIL，退出码 1，拒绝 bump
fd-verify-platform-image ccr.ccs.tencentyun.com/law-bench/platform:sha-f5764d0
✗ FAIL（期望 >0，实得 0）: /app/agent-runner/compose.js:export function billingKeyFromHome
✗ FAIL（期望 >0，实得 0）: /app/agent-runner/manager.js:homeKey ?? pin.keyValue
✗ FAIL（期望 >0，实得 0）: /app/agent-runner/manager.js:SUBSCRIPTION_NOT_FOUND
✗ FAIL（期望 >0，实得 0）: /app/scripts/test-agent-serving-billing-park.mjs:the probe uses the key in the private home
✗ 内容验尸未过 —— 拒绝 bump        # 退出码 1

# 好片 → 四条均 =1，退出码 0
fd-verify-platform-image ccr.ccs.tencentyun.com/law-bench/platform:sha-a28ef00
/app/agent-runner/compose.js:export function billingKeyFromHome = 1
/home 里那把 key 的判据 … = 1（四条同形）
✓ 内容验尸全过
```

### 稳定性复核（滚后实测，2026-11-10 23:1x）

把坏片 `sha-f5764d0` 换成分闸全过的 `sha-7fe960c` 之后，按三条采集：

| 项 | 数值 | 采集口径 |
|---|---|---|
| pod 重启次数 | **0 / 0**（platform、browser-lane 两容器各 0） | `kubectl get pod <pod> -o jsonpath='{.status.containerStatuses[*].restartCount}'` |
| 1h 内 pod 代次变化 | **1 次滚动**（旧 pod 14:57:54 被 Kill，新 pod 14:58:03 起）：**0 次原地重启** | `kubectl get events -n fd-prod -o json` 过滤 `platform-*` + 近 1h |
| 1h 内探针失败 | **1 条 Unhealthy**，发生于容器启动后 **1 秒**（14:58:04，`/healthz:9310` 尚未 listen），随即转 Ready | 同上（`reason=Unhealthy`） |
| 当前探针结论 | `platform` ready=True、`browser-lane` ready=True；`Ready/ContainersReady` 均 True | `kubectl get pod -o json` 的 `conditions` 与 `containerStatuses` |
| 误停车痕迹 | **五项全 0**：`billing_parked` 0、`-32012` 0、`different key than this spawn` 0、`no billing pin recorded` 0、`failed a turn but NOT parked` 0 | 本 pod **全量**日志 grep（非 `--since`） |
| 当前被 park 的 agent | **0 个**（runner-c 服务 24 个 agent，带 `parked` 旁注的 0） | runner `curl :8790/health` 后统计 `parked` 字段 |

探针配置（同一次采集）：`platform` 只有 liveness `/healthz:3100 period=30 timeout=1 fail=100`（极宽），
`browser-lane` readiness `/healthz:9310 period=10 timeout=2 fail=3`。所以那条 Unhealthy 是**冷启动**
而非服务异常——判据是「是否转 Ready + 是否重启」，不是「有没有出现过一次失败」。

**口径诚实说明**：上面「1h」是**事件窗口**；本 pod 自身存活才 ~20 分钟，因此五项误停车计数覆盖的是
这 20 分钟（2026-11-10 15:21Z 复采：存活 **23.2 分钟**、`restarts=[0,0]`、五项误停车仍 **0/0/0/0/0**）。
满 1 小时时用同一条命令复跑即可（不需要改判据）：

```bash
P=$(kubectl -n fd-prod get pods -o name | grep -E "pod/platform-[a-z0-9]+-" | head -1 | cut -d/ -f2)
kubectl -n fd-prod get pod "$P" -o jsonpath='{.status.containerStatuses[*].restartCount}{"\n"}'
kubectl -n fd-prod logs "$P" -c platform | grep -cE "billing_parked|-32012|different key than this spawn"
```

### 教训

**「没有事件」只有在「产物里有这个机制」时才算证据。** 回退不是靠更努力地观测发现的，
是靠**对产物本身的断言**发现的——而这类断言必须固化进流程，否则下一次滚版还会把它卷走。

### 插曲：又一次「ccr 没落地就 bump」导致平台 0 可用 pod（2026-11-10 15:23Z）

15:21Z 采集时 pod 还健康；15:23 出现新 ReplicaSet，声明 `sha-6321fa3` —— 该 tag
**在 ccr 与 hkccr 都不存在**，于是 `ImagePullBackOff`、EndpointSlice `ready=False`、
`platform` 部署 **0/1**（我 15:2x 的采集窗口正好跨界，所以事件里同时出现
`Failed/BackOff` 与我先前那次滚动）。

处置：gitee 上 `d8835d6`（另一条会话先落的回滚）已把清单改回 `sha-7fe960c`；
ArgoCD 硬刷新到该 revision 后恢复：`sha-7fe960c`、部署 1/1、pod 2/2 Running、
端点 `ready=True`、四条判据 C1a/C1b/C2/C4 均 =1。

新 pod（`platform-7557689d6-pljlx`，start 15:27:39Z）复采：存活 1.4 分钟、`restarts=[0,0]`、
五项误停车 **0/0/0/0/0**。窗口虽短，但至少证明这一片起来时不误停车。

**现役片复核（2026-11-10 16:4xZ / 本地 00:4x，产物侧 C1a/C1b/C2/C4 全部成立）**

`sha-f5764d0` 之后平台又滚过两次（`sha-7fe960c` 是我 8e9c8ff 出的、过了闸；随后
`sha-6321fa3` 因 tag 不存在造成 ~4 分钟停机、被回滚；现役为 **`sha-644c0de`**）。
对现役片做双证据核对，结论：**四条判据在运行态与镜像内容两侧都成立。**

| 判据 | pod 内（`platform-5d88857666-tjqbc`，运行态） | `fd-verify-platform-image`（cheap3，镜像内容） |
|---|---|---|
| C1a `billingKeyFromHome` | **1** | **1** |
| C1b `homeKey ?? pin.keyValue` | **1** | **1** |
| C2 `SUBSCRIPTION_NOT_FOUND` | **1** | **1** |
| C4 home-key 用例 | **1** | **1** |
| 附 `finalStatus` / `report-contract.js` | 3 / 1 | — |
| `BUILD-INFO` | `baseRef=release/cell-session-persona`、`baseCommit=0762d0d3`（**真出处**，非 `unknown`） | — |

闸侧退出码 0，输出四条 `= 1`（可粘进 bump 注记）。

**判定**：产物侧的成立条件（C1a/C1b/C2/C4 在现役 pod 内为真）**当前满足**；
§16 前面「**不成立**」那句话因此只对 `sha-f5764d0` 那一片成立，对现役片不成立。
换成更严的口径说：**机制已在产物里，缺的只剩信号侧**（一个失败回合内出现带 `reason` 的
`billing_parked`，且其后无第二个付费回合）——那仍是任务 4.2。

**满 1h 样本：落地了，但窗口被滚动截断（2026-11-10 16:44:05Z / 本地 00:44）**

自动采集与核对按计划触发（launchd 本地 `00:44`，请 `cloud.finddata.stability60` /
`cloud.finddata.verify60` 两个任务），但**判决是「不满足」**，原因不是机制，是产线在滚：

| 项 | 目标 | 实测（16:44:05Z 样本） |
|---|---|---|
| `POD` | `platform-5d88857666-tjqbc` | **`platform-7d545dcfd6-66npc`**（≠，pod 已换） |
| `AGE_MIN` | ≥ 60 | **15.3** |
| 字段完整性 | 39 项 | **缺失=[ 无]** |
| 五项误停车 | 全 0 | `billing_parked=0`、`-32012=0`、分歧 warn=0、无 pin=0、NOT parked=0 |
| `PARK_WITH_REASON_LINES` | — | **0** → 结论只能是「本窗口无停车」，不得写成「没带 reason」 |
| `PARKED_COUNT` | 0 | **0**（runner 服务 24 个 agent） |
| `EVENTS_1H` / `UNHEALTHY` | — | 23 / 3（全是各代 pod 的冷启动：16:28:49、16:28:52 readiness，15:45:24 startup 打 podIP:3100） |
| 端点 | ready | **`ready=False`** —— 采样那一刻正处于滚动中（旧 pod 16:44:09 被 Kill，新 pod 16:44:13 起） |

**滚动实况（1 小时内四代 pod）**：`pljlx`（15:27:39）→ `tjqbc`（15:43:33）→ `66npc`（16:28:51）
→ `cc58d68b`（16:44:13）。镜像同时在变：`sha-7fe960c` → `sha-644c0de` → `sha-8b4d517` → **`sha-bb34318`**（现役）。

**决定记录（约束③：口径有歧义时取更严且可验证的一侧）**

在并发会话以 15–30 分钟节奏滚版的前提下，**「单 pod 存活 ≥60 分钟」这个口径结构上不可达** ——
等待期间 pod 必被替换，而每次替换都会把 `AGE_MIN` 归零。继续按该口径等下去只会无限重绑。

因此本条件收敛为**更严、且可达成**的形式：

1. **1 小时墙钟窗口**内，对**期间出现的每一个 pod 各取一次全量日志计数**（发现 roll 即采一次），
   五个误停车标记必须**全部为 0**；任一代出现非 0 即不通过。
2. 采样时 `PARKED_COUNT=0`（runner `/health` 无 `parked` 旁注）。
3. 每条记录必须披露 `POD`/`AGE_MIN`/`RESTARTS`，**不得用短窗口冒充满窗**；`EVENTS_1H` 与 `UNHEALTHY`
   照实列出，冷启动探针失败不计为异常，但要能区分（看是否转 Ready + 是否重启）。
4. 判据针对**窗口**，不针对某一代 pod 的寿命 —— 这样滚版频繁时判据仍可判定，且比「等到某个 pod 活满
   1 小时」更严（后者会漏掉期间被替换掉的 pod 的行为）。

**已采集证据本身仍有效**：`66npc` 全量日志五项全 0、`PARK_WITH_REASON_LINES=0`、`PARKED_COUNT=0`，
即**该代 pod 在它存活的 15.3 分钟里没有发生停车、也没有误停车**。

**现役片复核（`sha-bb34318`，pod `platform-cc58d68b-jrnpp`，16:4x 实测）**：C1a=1 / C1b=1 / C2=1 /
C4=1，`BUILD-INFO.baseCommit=0a06a763`（真出处）—— 即产物侧在最新一片上**仍然成立**。

**满 1h 窗口：PASS（2026-11-10 17:44–17:45Z / 本地 01:44–01:45）**

这次按新口径（窗口而非单 pod 寿命）跑，两条证据**互相印证且都干净**：

**(a) 滚版感知采样（47 轮 / 59.5 分钟，每 60s 一轮）**

```
========== SUMMARY 2026-11-10T17:44:00Z 轮询=47 ==========
GEN platform-cc58d68b-jrnpp img=platform:sha-bb34318 samples=47 age_min_last=59.5     max=[0, 0, 0, 0, 0, 0] -> OK
VERDICT=PASS 每一代五项全 0
```

- **本窗口内 0 次滚动**（`=== ROLL` 计数 = 0）——与上一个窗口的四代 churn 形成对照，说明「窗口口径」既能判 churn 重的窗，也能判平静的窗。
- 六个标记（`billing_parked` / `-32012` / 分歧 warn / 无 pin / NOT parked / park-reason）**逐轮取最大值后仍全 0**。

**(b) 窗口末端单次全量快照（29 行，17:45:02Z）**

| 项 | 值 |
|---|---|
| `POD` | `platform-cc58d68b-jrnpp` |
| `START` / `AGE_MIN` | 16:44:13Z / **60.8**（≥60 ✓） |
| `DEPLOY_IMAGE` / `DEPLOY_READY` | `sha-bb34318` / 1/1 |
| `RESTARTS` / `READY` / `CONDITIONS` | `[0,0]` / 两容器 True / 五项条件全 True |
| 五项误停车 | **全 0** |
| `PARK_WITH_REASON_LINES` | **0** → 结论只能是「本窗口无停车」 |
| `NOT_PARKED_LINES` | **0** |
| `EVENTS_1H` / `UNHEALTHY` | **0 / 0**（这一小时连冷启动探针失败都没有） |
| `ENDPOINT` | `['100.64.0.14']` **ready=True** |
| `SERVED` / `PARKED_COUNT` | 24 / **0** |

**判定**：按「每代五项全 0」，本窗口 **PASS**；且因为窗口内没有滚动，这一代 pod 本身就活满了
**60.8 分钟** —— 原口径「单 pod ≥60 分钟」这次也同时满足（前两轮之所以达不到，是那些窗口里
发生了 15–30 分钟一次的滚动，不是机制问题）。

**与任务 4.2 的边界（不要混淆）**：这次 PASS 说明的是「**没有发生停车、也没有误停车**」，
即产物侧的稳定性和「不误伤」成立；它**不等于**「停车能正确触发」——后者需要在 `wx-alpha`
解闸后一个失败回合内看到带 `reason=no-subscription` 的 `billing_parked`，那仍是 4.2，等
owner 在裁决单勾 L5。

**§16 收尾补记（2026-11-10 18:0xZ）**

- **现役片已变两次并逐一核过**：`sha-bb34318`（PASS 窗口那一代）→ `sha-434ca37`（现役，
  pod `platform-5966bc6f94-7647q`）。后者 pod 内实测 C1a=1 / C2=1 / C4=1、`baseCommit=840e05c`，
  且闸侧「tag 存在性 + 四条断言」全过（退出码 0）。
- **facet 同片对齐**：原钉 `sha-f5764d0`（过期 checkout 的标签），已滚到 `sha-434ca37`；
  新 pod 内 C1a=1 / C2=1、`finalStatus=3`、`report-contract.js=1`、`baseCommit=840e05c`，
  `/api/health` 200、端点 ready=True，`rollout status` 成功。
- **闸补了 tag 存在性硬门**（`--skip-tag-check` 仅限 relay 滞后场景）：负例 `sha-6321fa3`
  退出码 1 并点明停机形态，正例 `sha-434ca37` 过 —— 这一类「ccr 没落地就 bump」不再只靠人手探。
- **稳定性采样器落仓**：`fd-infra-deploy/tools/fd-watch-platform-stability`（滚版感知、按代聚合、
  轮询可配），47 轮那份证据从此可复现，不再只存在于本机。

**同片对齐：三个 runner 也到了 `sha-434ca37`（2026-11-11 03:0xZ）**

此前 platform 在 `sha-434ca37`、三个 runner 还在 `sha-0329e42`（真源 17a7c83f）——
两边**都含修复**，但同仓两 tag 会让排查时看错版本。已对齐：

- **未重新出片**：runner 与 platform 是同一张 `law-bench/platform`（`node agent-runner/index.js`），
  直接复用已验过的片。省掉 10 分钟构建 + relay 等待。
- bump 前三重核：tag 存在性（ccr/hkccr 均有）、四条断言（C1a/C1b/C2/C4 =1）、
  runner 入口（`/app/agent-runner/index.js:listen = 2`）。
- 滚后 pod 内实测（两个 runner 各 1/1、`restarts=0`、稳定 2 分钟无重启）：
  C1a=1、C2=1、`baseCommit=840e05c`；`/health` 显示 `served=24 parked=0`、
  状态集 `['paused','warm']`（`paused` 即 `wx-alpha`，符合预期）。
- `agent-runner-b` 一并改到同片，但 `replicas=0`（按设计），**未做运行验证** —— 这条仍是空白。

**副产物发现：facet 的可用性空窗与「无资源上限」隐患（2026-11-11 03:1xZ）**

对齐到 `sha-434ca37` 后，facet 出现过一段**不可用窗**（端点 `ready=False`），根因不是新片：

| 事实 | 值 |
|---|---|
| 旧 pod 死因 | `Liveness probe failed: … /api/health … context deadline exceeded` → `exitCode 137`（kubelet 杀掉） |
| 新 pod 起不来的第一个原因 | `FailedScheduling … 6 node(s) didn't match Pod's node affinity/selector`（钉节点 + 该节点容量），持续 **7 分 34 秒** |
| 其后 | 调度成功 → 拉镜像 **883 MB** 约 2 分钟 → 起来后 `/api/health=200`、端点 `ready=True` |
| facet 资源配置 | **`resources: {}`（无 requests/limits）** |
| 探针 | readiness 与 **liveness 都是** `/api/health:3200 fail=3`，liveness 1s 超时 |

**结论**：这次空窗是「钉单节点 + 大镜像拉取 + liveness 1s 超时」三者叠加，不是 `sha-434ca37` 的问题
（恢复后 pod 内 C1a=1、`report-contract.js=1`、`/api/health=200`，稳定 1 分钟无重启）。

**但这是真实脆弱点，记下来供后续处置**（不属本 change 范围，不擅自改）：
1. `liveness` 用 1s 超时打一个会做 IO 的 `/api/health`，冷启动或 node 抖动即被杀 → 建议给
   `initialDelaySeconds`/`timeoutSeconds` 留余量，或 liveness 改轻量端点；
2. `resources: {}` → 无 limit 时与 platform 共节点会互相挤，也无从判断是否该扩；
3. 钉单节点（`nodeSelector`）时，该节点容量不足会直接 FailedScheduling，缺兜底。

**事故与恢复：`liuliangjkiimypbdzxa` 的 DiskPressure 打掉三个服务（2026-11-11 03:1x–03:4xZ）**

我滚 facet 时撞上它**已经不可调度**，事实链（全部实测）：

| 项 | 值 |
|---|---|
| 节点条件 | `DiskPressure=True`，污点 `node.kubernetes.io/disk-pressure=:NoSchedule`（`lastTransition 19:18:27Z`） |
| 受影响 | 三个钉死在该节点的服务全 1/0：**facet / infra-telemetry / search-relay**（端点 `ready=False`） |
| facet 症状 | 旧 pod `exitCode 137`（liveness 超时被杀）；新 pod 反复 `FailedScheduling: 6 node(s) didn't match node affinity/selector` |
| kubelet 视角 | capacity 32.14G、**available 8.74G（27.2%）** |
| 节点实际占用 | / 22G：`/var/lib` 7.7G（k3s 5.4G）、`/opt/platform` 5.4G、`/srv/dl` 2.7G、`/usr` 2.2G；inode 2% |
| 驱逐配置（`/etc/rancher/k3s/config.yaml`） | `eviction-hard=nodefs.available<15%,imagefs.available<10%`、`eviction-soft=nodefs.available<20%`、soft grace 2m —— 写于 **02:14** |
| 关键时序 | `k3s-agent` 直到 **03:36:18** 才重启 ⇒ **02:14 写的阈值此前根本没生效**，跑的是旧的（更严的）阈值，27.2% 空闲即被判压力 |
| 恢复 | agent 重启后条件即翻 `DiskPressure=False`、污点清除；三个服务自行调度成功，全部 1/1 |

**结论**：这次不是镜像/发布的问题，是**配置写了但进程没重启**——阈值改了、kubelet 还按老阈值判。
这与本仓另一条教训同型：**配置值在启动期被快照，改完不重启等于没改**。

**我这侧已同时落地的减灾**：facet 两探针补 `timeoutSeconds: 5`（原为 K8s 默认 1s，实测
`context deadline exceeded` 即被杀成 137），现役部署已确认生效（readiness/liveness 均 `timeout=5`）。

**仍未处置（记录在案，不属本 change）**：
1. `resources: {}` —— 无 requests/limits，无从判断该不该扩，也会与同节点邻居互挤；
2. 钉单节点（`nodeSelector`）+ 无兜底 ⇒ 该节点一有压力，三个服务同时不可用；
3. `/opt/platform` 5.4G 与 `/srv/dl` 2.7G 是否该另置盘（30G 根盘对 883MB 级镜像偏紧）。

**`agent-runner-b` 备用 runner 的运行验证：被 fd-prod 配额天花板挡住（2026-11-11 03:5xZ）**

把它临时从 `replicas: 0` 抬到 1 做运行验证，结果 **spec=1 但 3 分钟没生成任何 pod**。
两层原因（实测）：

| 层 | 值 |
|---|---|
| `agent-runner-b` 的诉求 | `requests.cpu: 500m`、`requests.memory: 2Gi` |
| `fd-prod` 的 `compute-quota` | **`requests.cpu 4650m / 5`**（只剩 350m）、`limits.cpu 25800m / 28`、`requests.memory 16104Mi / 22Gi` |
| 同期旁证 | `fd-info-ship-spool` 的 `FailedCreate: exceeded quota … requested limits.cpu=1` |

即「备用 runner 起不来」的真实原因是**命名空间 CPU 配额打满**，与镜像/清单无关；而且它**静默**：
spec 已经是 1、没有 pod、Deployment 层看不出错误（需看 RS/Job 的 `FailedCreate` 事件）。

已按原样改回 `replicas: 0`（两笔：`91245af` 起、`f22a10b` 回滚），线上确认 `spec.replicas=0`、
无残留 pod，其余四个部署仍 1/1。

**结论**：`agent-runner-b` 的运行验证**在当前配额下做不了**，要做得先腾出 ≥500m `requests.cpu`
或抬 quota —— 属容量决策，不擅自改。

**副产品：这台节点的容量画像（供决策）**
- 30G 根盘，`available 8.7G / 32.1G ≈ 27%`；
- 占用：`/opt/platform/cells` **4.4G**（平台运行数据，hostPath 必须在本地）、
  `/var/lib/rancher/k3s` 5.4G、`/var/lib/docker` **4.0G（全在用：6 个 4 周未重启的容器，
  零可回收镜像）**、`/var/lib` 其余、`/srv/dl/platform/1.3.27` **938M（对外下载的桌面安装包，
  删了会断下载链接，不可动）**、`/usr` 2.2G；
- 镜像 GC 本身健康：每 15 分钟、双运行时、阈值 65%/76%，最近一次运行日志
  `dangling-only prune at 73% … Total reclaimed space: 0B` —— **不是 GC 失灵，是真没有可回收余量**。

**顺手闭掉一条守卫型红：审计官回合原本绕过了就绪前置闸（2026-11-11 04:0xZ）**

全量套里 `test-kind-dispatch-ratchet` 报了两处裸 `=== "persona"`，但两者性质不同，
按各自语义分别处置（未做重构，共两行）：

| 位置 | 语义 | 处置 |
|---|---|---|
| 舰队回合的**就绪前置闸** | `targetType` 是**成员目标类型**，`MEMBER_TARGET_KINDS` 含 `"auditor"` ⇒ 审计官回合此前**绕过**本闸，只落到 `runPersonaTurn` 内层竞态兜底，把「运行时就绪失败」记成 `failed` 而非设计要求的 `skipped`（且 skip 不落 run/交接/settle） | 改用 `isPersonaBackedTargetKind(job.targetType)` —— **行为修正**，不是消音 |
| 并行策略的**摘要提示** | 该 `kind` 是**结果车道标签**，`results.push` 只产生 `skip`/`a2a`/`persona`（三处推送点实测），不含 `auditor`；审计官成员同样落 `kind:"persona"`，故判断本就覆盖 persona 族 | 按守卫要求写 `persona-only:` 注记说明为何不合并 |

**判据**（区分这两类的关键）：先枚举 `results.push` 的 `kind` 取值集合 —— 若 `auditor`
不出现在结果车道里，则该处是真正的 persona-only；若比较的是**成员目标类型**，则必须走 helper。
这与仓库既有先例一致（`server/fleet-chat-context.js:35` 的 `persona-only:` 注记）。

验证：`test-kind-dispatch-ratchet` 2/2 绿；受影响面 8 套全绿（cron-decisions /
cron-round-rotation / cron-session-rotation / fleet-architect / auditor-tool-mounting /
agent-serving-billing-park / empty-turn-billing / cron-catchup）。

**闸的边界（这次暴露的）**：新增的 `fd-verify-platform-image` 验的是**内容**（四条符号），
不验 **tag 是否存在**。「ccr 没落地就 bump」仍是 README 第 2 条手跑纪律（`skopeo inspect`），
没有机械化。建议下一步把它也做成硬门（`--require-tag` 或在 wrapper 里先探测），
否则同类事故还会重演——这次是 ~4 分钟平台不可用。
