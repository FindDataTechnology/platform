# Harness Delivery Matrix：持续自检与排查手册

> 归属 change：`openspec/changes/flotilla-multi-device-session-layer/`（任务 11.2 / 11.3）
> 被满足的既有 spec：`harness-delivery-matrix`（install / skills / toolface / capture / recall 四面）。本 change **不产生** delta spec——flotilla 只是新的实现者。
> 脚本：`scripts/lib/harness-delivery-matrix.mjs`｜测试：`scripts/lib/harness-delivery-matrix.test.mjs`
> 状态基准：2026-12-11。本机结论是 **RED**（四面全 `missing`），原因见第 7 节；未跑过的真机项不写成已通过。

## 1. 它回答什么，不回答什么

它回答：**对每个 flotilla profile 的每一面，有没有证据证明这一面真的交付了。**

它不回答「配置文件写对了吗」。`facet/cli/facet.js:4116` 已经立过这条规矩：配置存在 ≠ 能力成立。一个写好了 `harness: "flotilla"` 的 pack manifest、一份绿色的 catalog、一次 `npm i acpx` —— 都只是**声明**。只有真跑过一次的产物才算证据。

所以脚本自己**从不执行**这些枪。它读实跑留下的 artifact，验三件事（`evaluateSource`，`scripts/lib/harness-delivery-matrix.mjs:182`）：

1. artifact 自称的来源与它声称要证明的面对得上（`normalizeArtifact`，`:135`）
2. 跑成功了（`ok: true`，且 `at` 是合法时间戳）
3. 还没过期（默认 36 小时，`DEFAULT_MAX_AGE_HOURS` `:120`），且**覆盖了这个 profile**

任一条不满足，这一格就是红的，并把**它实际去读的路径**打出来。这是全篇最重要的一条设计：**本机产不出来的绿，比红更坏。**

## 2. 四面 → 一个证据源

`FACE_SOURCE`（`:69`）是一张写死的表。一处映射写错，矩阵就会把 contracts 的绿说成「skills 已交付」——所以它被测试钉住（`harness-delivery-matrix.test.mjs`，「each of the four faces has exactly one evidence source」）。

| 面 | 证据源 | 产物 | 生产命令 | 覆盖粒度 |
|---|---|---|---|---|
| `skills` | `acpx-conformance` | `evidence/acpx-conformance.json` | `pnpm --filter acpx run conformance:run` | 按 profile |
| `toolface` | `acpx-conformance` | 同上（一次 conformance 同时证两面） | 同上 | 按 profile |
| `capture` | `contracts-suite` | `evidence/dsh-contracts.json` | `node scripts/dsh-contracts.mjs` | 层（不分 profile） |
| `recall` | `flotilla-doubao-real-gun` | `evidence/flotilla-doubao-real-gun.json` | 见下 | 按 profile |

`recall` 的完整命令（`EVIDENCE_SOURCES` `:81` 里的原文，`--print-runbook` 打印同一串）：

```bash
node scripts/flotilla-doubao-real-gun.mjs \
  --agent 'doubao acp serve' -s test-task --timeout 60 \
  "读取 CPI_YOY @ 2024-02-01"
```

**为什么要区分覆盖粒度**：一次 doubao 真机枪只证明 doubao 会 recall。把它摊到 `kimi` 头上，就是拿一个 profile 的证据冒充十二个。`covers: "per-profile"` 的源必须在 artifact 的 `profiles` 里点名；`covers: "layer"` 的源（我们的 wire contracts）才对齐所有 profile。`resolveCell`（`:237`）只做这一件事，没有启发式。

## 3. 取值语义

**格子级**（profile × face）：`present` / `stale` / `missing`。

- `present`：源 `ok` + 未过期 + 覆盖该 profile
- `stale`：artifact 在，但过期了 —— 重跑即好
- `missing`：没有 artifact / 读不动 / 来源对不上 / 没覆盖这个 profile —— 原因写在 `reason` 里

**面级**（`faceValue` `:271`，四个面各出一个值，这是任务 11.2 要的「四面取值」）：

| 值 | 含义 |
|---|---|
| `present` | 所有 profile 在这一面都是 `present` |
| `partial` | 一部分 profile 是 `present` |
| `stale` | 一个都不 `present`，但全是过期（重跑就绿） |
| `missing` | 其余情况——没有东西可刷新 |

**不取平均**：十二个 profile 里十一个绿、一个红，整个矩阵 `ok = false`。任务 7.8 的判据就是「所有 profile 四面均 present」，一次例外都不行。

## 4. 产物格式（artifact contract）

三个源同一套，versioned，手写即可（真跑完照着日志填）：

```json
{
  "kind": "harness-delivery-matrix-evidence",
  "version": 1,
  "source": "acpx-conformance",
  "ok": true,
  "at": "2026-12-11T02:00:00.000Z",
  "artifact": "evidence/acpx-conformance-2026-12-11.log",
  "profiles": ["doubao", "claude-code"],
  "detail": "14/14 PASS"
}
```

- `kind` / `version` / `source` 三者必须同时对上，否则 `invalid`（`artifact_kind_mismatch` / `artifact_version_unsupported` / `artifact_source_mismatch`）。
- `at` 是**跑的时间**，不是写文件的时间。`invalid` 的 `artifact_at_invalid` 专治「凭记忆补一个时间」。
- `artifact` 指向原始日志；矩阵打印的是**这个路径**，不是 JSON 自己——读者能顺着去看原始输出。
- `detail` 只用于人读。它不参与判定；判 `ok` 只看 `ok` 字段。

> 注意 `evidence/` 目前不在 `.gitignore` 里，也没有提交过。artifacts 是每次真跑的产物，不进库；`.gitignore` 不在本 change 的文件白名单内，故此处只做记录。

## 5. 怎么跑

```bash
# 人读表（四面取值 + 证据路径 + 逐 profile 网格 + 红时的原因）
node scripts/lib/harness-delivery-matrix.mjs

# 只有结构化 JSON（探针/CI 用）
node scripts/lib/harness-delivery-matrix.mjs --json

# 只打印「要产出什么、跑哪条命令」，不跑任何东西
node scripts/lib/harness-delivery-matrix.mjs --print-runbook

# 只查几个 profile / 换证据目录 / 放宽新鲜度
node scripts/lib/harness-delivery-matrix.mjs --profiles doubao,kimi --evidence-root /var/lib/facet/evidence --max-age-hours 48

# 明确不告警（本机复跑时用，免得打真频道）
node scripts/lib/harness-delivery-matrix.mjs --no-alert
```

退出码：`0` 四面全 present｜`1` 红（表已打印、已按需告警）｜`2` 用法/配置错（未知参数、catalog 读不出 flotilla profiles）。

profile 列表**不写第二份**：`loadFlotillaProfiles`（`:432`）从 `lib/harness-catalog.json` 的 `harnesses[flotilla].execute.profiles` 读。catalog 里没有就抛 `CATALOG_FLOTILLA_PROFILES_MISSING`，不猜一个默认值——猜出来的 profile 列表会让矩阵去验不存在的车道。

单测（本机可跑，无网络 / 无 acpx / 无 PG）：

```bash
node --test scripts/lib/harness-delivery-matrix.test.mjs
```

## 6. 告警：Mattermost `#facet-harness-matrix`

红矩阵 → POST 一条到 `#facet-harness-matrix`（频道写死在 `MATTERMOST_CHANNEL` `:113`，任务 11.2 指定的就是它，不给配置项）。

Webhook 取 `MATTERMOST_HARNESS_MATRIX_WEBHOOK`，回落 `MATTERMOST_WEBHOOK_URL`。

投递结果**永远照实写**（`postAlert` `:411`）：

| `code` | 含义 |
|---|---|
| `delivered` | 2xx，附 `status` |
| `no_webhook` | 没配 webhook。矩阵照样红，但**不会谎称告警过** |
| `no_fetch` | 运行时没有 fetch |
| `http_error` | 非 2xx，附 `status` 与响应体前 300 字 |
| `network_error` | 抛异常，附 `error` |
| `not_needed` | 矩阵是绿的，没发 |
| `suppressed` | 传了 `--no-alert` |
| `not_attempted` | 内部占位（不应出现在 CLI 输出里） |

告警正文固定四段：`RED` 头 + `n/4 faces 不 present` + 每个红面一行（面 / 面值 / `x/12 present` / 证据路径 / 第一条失败原因）+ 生成时间。

## 7. 当前状态（2026-12-11，本机）

```
[harness-delivery-matrix] 12 flotilla profiles × 4 faces | generated 2026-12-11T13:25:22.302Z | RED
face=skills   value=missing  evidence=…/evidence/acpx-conformance.json       source=acpx-conformance (present=0 stale=0 missing=12/12)
face=toolface value=missing  evidence=…/evidence/acpx-conformance.json       source=acpx-conformance (present=0 stale=0 missing=12/12)
face=capture  value=missing  evidence=…/evidence/dsh-contracts.json          source=contracts-suite (present=0 stale=0 missing=12/12)
face=recall   value=missing  evidence=…/evidence/flotilla-doubao-real-gun.json source=flotilla-doubao-real-gun (present=0 stale=0 missing=12/12)
EXIT=1
```

**这个红是诚实的**，且这正是任务 7.2 / 7.8 还没勾的原因。本机缺三样东西，缺哪样、谁补、补完看哪里：

| 缺的东西 | 为什么本机没有 | 解除条件 |
|---|---|---|
| acpx@0.23.0 安装 + 真 agent host | 本机无网、无 `node_modules`；conformance 需要真 agent 进程 | 有网的机器 `pnpm add -w acpx@0.23.0` → `pnpm --filter acpx run conformance:run` → 写 `evidence/acpx-conformance.json` |
| `node_modules`（contracts suite） | 同上 | 装上依赖后 `node scripts/dsh-contracts.mjs`（应 22/22）→ 写 `evidence/dsh-contracts.json` |
| `@bytedance/doubao-cli` + `ACPX_AUTH_ANTHROPIC` BYOK | 真机枪要真进程、真 key | 真机跑 5.2 → 写 `evidence/flotilla-doubao-real-gun.json` |

三份 artifact 齐了、`at` 在 36 小时内，矩阵自然转绿，7.2 / 7.8 才有资格勾。

**11.1（`chain-probes.json` 注册）本轮未做**：探针注册在 `fd-infra-deploy` 仓的 `tools/chain-probes.json`，属跨仓改动，按本轮约束不动，保持 `[ ]`。解除条件：在 `fd-infra-deploy` 里加一条 `interval: daily`、`cluster: all`、`labels: [harness, delivery-matrix]` 的 probe，命令指向本脚本，并验 `chain-probes-gate` 能读到它。

## 8. 排查手册

按现象查，别按猜测查。

### 8.1 整面 `missing`，reason 说 `no artifact at …`

没跑过，或者跑到了别的目录。`evidencePath` 就是它找的那一个绝对路径——照抄去 `ls`。

- 想换目录：`--evidence-root <dir>`（脚本按 basename 找，`acpx-conformance.json` / `dsh-contracts.json` / `flotilla-doubao-real-gun.json`）。
- 想确认该跑什么：`--print-runbook`。

### 8.2 `invalid` + `artifact_source_mismatch`

artifact 的 `source` 和它要证明的面不是一对。常见成因：把 `dsh-contracts.json` 复制成了 `acpx-conformance.json`。别改文件名蒙过去——重跑对应的枪。

### 8.3 `invalid` + `artifact_kind_mismatch` / `artifact_version_unsupported`

格式不是第 4 节那份。`kind` 必须是 `harness-delivery-matrix-evidence`，`version` 必须是 `1`。格式升级时这两处一起动，否则老 artifact 会被静默当成新格式读。

### 8.4 `invalid` + `artifact_at_invalid`

`at` 不是 ISO 时间。`new Date("2026-12-11")` 能解析，但 `"昨天"` 不行——`Date.parse` 返回 `NaN` 就判红。这条专治「凭记忆写个时间」。

### 8.5 `stale`，reason 带 `(limit 36h)`

artifact 是真的，只是旧了。日更探针 36 小时容差允许漏跑一次；连漏两天就红，这是有意的——「一周前的绿」不是今天的证据。重跑对应命令，或显式放宽 `--max-age-hours`（宽松要写在 CI 配置里，别口头放宽）。

### 8.6 面是 `partial`，只有 doubao 绿、别的 profile 红

`acpx-conformance` 和 `flotilla-doubao-real-gun` 都是按 profile 计的证据。artifact 的 `profiles` 里写了谁，就只绿谁。要绿 kimi 就得真跑 kimi——把 `profiles` 数组加长不是证据，是伪造。

### 8.7 全绿但 7.8 还是不该勾

检查 `--json` 输出里的 `profiles` 数组是不是 12 个（catalog 的 `flotilla.execute.profiles`），以及 `sources.*.at` 是不是**同一次真实运行**的时间。跨三天的三份 artifact 拼出来的绿，不是同一天的交付。

### 8.8 告警没到频道

先看 `alert.code`：

- `no_webhook` → 没配 `MATTERMOST_HARNESS_MATRIX_WEBHOOK` / `MATTERMOST_WEBHOOK_URL`。矩阵是红的，只是没人被叫醒。
- `http_error` + `status` → webhook 失效/频道被删/URL 错（Mattermost 对不存在的频道通常回 4xx，`body` 里有原文）。
- `network_error` → 出站被挡或 DNS 失败。这条**不等于**频道没问题，两件事分开查。

## 9. 与其它门的关系

| 门 | 关系 |
|---|---|
| `npm run acpx:upgrade-check` | 升级门。它管「pin 两处同值 + contracts 绿」，且**明说** conformance 需要真机（`{status:"requires-real-machine", run:false}`）。本矩阵管「四面有没有证据」。两者都不代跑真机。 |
| `openspec` 任务 7.2 / 7.8 | 由本矩阵的输出判定。矩阵红 → 两项不勾。 |
| `openspec` 任务 11.1 | `fd-infra-deploy/tools/chain-probes.json` 的日更注册，跨仓，本轮未做（见第 7 节末）。 |
| `scripts/generate-harness-matrix-doc.mjs` | **不是**同一个矩阵。那个渲染的是 `docs/ecosystem/harness-compat-matrix.md`（13 个 target 的配置兼容面，`lib/harness-compat.mjs` 是数据源）。那个答「配置写成什么样」，这个答「有没有真跑过的证据」。别把两者混成一个绿。 |
