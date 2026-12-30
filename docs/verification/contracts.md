# 契约：验证脚手架跨包契约（D1–D8）

六个 change 并行落地（verification-scaffold-kernel / -manifest / -providers / -label / -scan / -sample），彼此不 import 对方未落地的符号。为让并行包互不阻塞，本文把**跨包契约**先固定下来：字段名、枚举值、错误码、目录归属。包内实现细节自由，但对外结构不得偏离本文件；偏离处必须在 spec delta 里显式改契约并抬版本。

## D1 判定核（claim / verdict）· 归属 `lib/verification-kernel.js`

唯一职责：把「claim + 证据 + 误差界」折成三态。纯函数、无 IO、无网络、无随机。

```jsonc
// verification-claim/1
{
  "schema": "verification-claim/1",
  "id": "fan-axial.airflow",
  "metric": "airflow",
  "unit": "m3/h",
  "level": "L0",                      // 要求的校验等级 L0|L1|L2|L3
  "target": { "value": 120.0, "tolerance": 0.05 },   // tolerance 为相对量（0.05 = ±5%）
  "evidence": [                        // 可为空；空 = missing_evidence
    { "id": "sim-run-001", "value": 118.4, "bound": 0.6, "source": "cfd-gci" }
  ]
}

// verification-verdict/1
{
  "schema": "verification-verdict/1",
  "claim_id": "fan-axial.airflow",
  "state": "pass",                                   // pass | fail | undetermined
  "reason": "within_tolerance",                      // 见 D1.2 枚举
  "bound": 0.6,                                      // 误差界（与 claim.unit 同量纲的绝对量）
  "children": [],                                    // 组合时填入子裁决
  "demoted_by": []                                   // 造成最弱环的子件 id
}
```

### D1.1 三态判定顺序（短路，先严后宽）

1. `evidence` 缺失或全部 `value == null` → `undetermined` / `missing_evidence`；
2. `claim.level` 高于可用校验器等级 → `undetermined` / `no_verifier`（由调用方传入 `verifier.maxLevel`，缺省 `L0`）；
3. 证据区间 `[value - bound, value + bound]` 与目标区间 `[target*(1-tolerance), target*(1+tolerance)]` **不相交** → `fail` / `out_of_tolerance`；
4. 证据区间**完全落在**目标区间内 → `pass` / `within_tolerance`；
5. 相交但不包含 → `undetermined` / `bound_overlaps_target`（区间跨越边界，判据不足以定性）。

`undetermined` 永不等于 `pass`；任何实现不得把 5 折成 3 或 4。

### D1.2 reason 枚举（封闭集，新增值必须抬 schema 版本）

`within_tolerance` `out_of_tolerance` `missing_evidence` `no_verifier` `bound_overlaps_target` `not_implemented` `unmeasurable_target` `weakest_child`

### D1.3 组合（最弱环）

`combine(verdicts)`：`state` = 最弱环（`fail` 与 `undetermined` 视作同级弱于 `pass`；同时存在时取 `fail`，并在 `demoted_by` 记录全部非 pass 子件 id），`bound` = `max(children.bound)`，`reason` = `weakest_child`（当存在非 pass 子件）。父 `bound` **不得小于**任何子件 `bound`（区间只能变宽）。

## D2 manifest 契约 · 归属 `lib/ability-manifest.js` + `schemas/ability-manifest.schema.json`

```jsonc
// ability-manifest/1
{
  "schema": "ability-manifest/1",
  "id": "fan-axial-l0",
  "version": "0.1.0",
  "title": "轴流风扇气动 L0 判定",
  "requires": { "providers": ["verifier", "memory"], "grades": ["L0"] },
  "grades": ["L0"],                     // 本件声明能达到的最高校验等级
  "contract": { "metric": "airflow", "unit": "m3/h", "tolerance": 0.05, "owner": "signer@team" },
  "ontology_ext": ["rotating-machinery.axial-fan"],
  "paradigm": "physics-calibration-v1",
  "provider_prefs": { "verifier": "l0-numeric", "memory": "local-json" }
}
```

- 六个槽 `requires` `grades` `contract` `ontology_ext` `paradigm` `provider_prefs` **必须存在**（可为空数组/空对象，但字段必须在）；缺字段 → `MANIFEST_SLOT_MISSING`。
- **禁止实现字段**：`implementation` `memory_config` `rbac_policy` `code` `entry` `handler` 任一出现 → `MANIFEST_IMPLEMENTATION_FORBIDDEN`（硬拒绝，不写产物）。
- 校验通过输出 `{ ok: true, id, version, slots: {…六槽摘要} }`；失败输出 `{ ok: false, code, path }` 且 `process.exitCode = 1`。

### D2.1 绑定缺失降级

`resolve(manifest, registry)`：对 `requires.providers` 逐个查注册表。
- 全部命中 → `{ state: "ok", effectiveGrades: manifest.grades }`；
- 有缺失 → `{ state: "degraded", binding_missing: ["memory"], effectiveGrades: ["L1"], downgraded: [{provider:"memory", to:"L1"}] }`，**不** 返回 blocked，**不** 抛错。
- `effectiveGrades` 只能是 `manifest.grades` 的子集，且最高不超过 `L1`（v1 只有 L0/L1 可降级）。

## D3 provider 契约 · 归属 `lib/verification-providers/`

接口固定、实现可换。每类 provider 一个文件 + `index.js` 注册表：

| 类 | 接口方法（签名固定） | v1 内置实现 |
|---|---|---|
| `memory` | `read(scope, key)` / `write(scope, key, value)` | `local-json`（目录下 jsonl） |
| `rbac` | `can(subject, action, resource) → boolean` | `allow-all`（本地无身份） |
| `verifier` | `maxLevel()` / `check(claim) → verdict` | `l0-numeric`（D1.1 的 3–5 步） |
| `ontology` | `resolve(term) → {id, unit, parents}` | `static-map` |
| `paradigm-runner` | `run(paradigmId, params) → {ok, output}` | `passthrough` |

- 注册表 API：`register(kind, implId, impl)` / `get(kind, implId)` / `list(kind)`；重复 id 覆盖需 `{ replace: true }`，否则 `PROVIDER_DUPLICATE`。
- **未实现等级**：`verifier.maxLevel() < claim.level` 时返回 `undetermined` + `not_implemented`，不得抛错、不得返回 `pass`。`l0-numeric` 的 `maxLevel() = "L0"`，因此任何 `L1+` claim 得到 `not_implemented`。
- 两份同 kind 实现互换后，`check` 返回对象必须同 schema 字段集（`verification-verdict/1`）。

## D4 标签与签名 · 归属 `lib/ability-label.js`

```jsonc
// ability-label/1
{
  "schema": "ability-label/1",
  "ability": "fan-axial-l0",
  "version": "0.1.0",
  "content_digest": "sha256:…",         // 件内容摘要
  "grade": "platform",                  // platform | verified@L2 | unverified
  "bound": 0.6,
  "deps": ["verifier:l0-numeric"],
  "contract_digest": "sha256:…",        // contract 原文摘要（四件套之一）
  "signer": "ed25519:…",                // 公钥指纹
  "signature": "base64:…"               // ed25519 over canonical-json(label minus signature)
}
```

- 签名用 `node:crypto` 的 ed25519；私钥文件不入库（`.keys/` 在 `.gitignore`），仓内只放测试用固定密钥对在 `samples/verification/keys/`（明确标注 test-only）。
- 验签失败 → `LABEL_SIGNATURE_INVALID`；失败不修改输入文件、不把等级降成 `unverified`。
- 组合：`combineLabels(labels)` → `{ grade, bound, weakest: [ids] }`；`grade` 取最弱（`platform` > `verified@L2` > `unverified`），`bound` 取 `max`，`weakest` 列出所有低于 `platform` 的件 id。**不拒绝**组合。
- 「四件套」= 标签 + 误差界（`bound`）+ 依赖清单（`deps`）+ 契约原文（`contract_digest` 指向的文件）；缺任一 → `LABEL_QUARTET_INCOMPLETE`（仅告警，不阻断分发）。

## D5 领域四问扫描 · 归属 `lib/verification-scan.js` + `scripts/verification-scan.mjs`

输入 `domain-spec/1`：

```jsonc
{
  "schema": "domain-spec/1",
  "name": "long-tail-axial-fan",
  "verifier_source": "local",     // local | delegated | literature
  "coverage": "0.3",              // 已有基准覆盖到的参数空间比例（估计可，标注来源）
  "cost_per_run": { "value": 40, "unit": "min" },
  "target": { "text": "风量提升 8%", "measurable": true, "metric": "airflow", "unit": "m3/h", "tolerance": 0.05 }
}
```

输出 `verification-scan/1`：四问答案（`q1_verifier` / `q2_coverage` / `q3_cost` / `q4_measurable`）+ `grade`（`L1|L2|L3`）+ `verdict`（`ready|draft|blocked`）+ `next`（下一步动作）。

- `verifier_source=local` → L1（本地可跑，最弱）；`delegated` → L2（需委托）；`literature` → L3（只有文献，不可执行）。
- `target.measurable=false` → `verdict=blocked`，`next` 必须列出**待签指标契约字段**（`metric` `unit` `tolerance` `owner`），且**不**产出样板。
- `cost_per_run` 缺失 → `q3_cost=unknown`，`verdict` 最高只能 `draft`。

## D6 零配置样板 · 归属 `samples/verification/fan-axial/` + `scripts/ability-init.mjs`

- `node scripts/ability-init.mjs --template fan-axial --out <dir>` 复制模板目录并打印下一步；`--self-check` 就地跑 `check.mjs`。
- 样板 `check.mjs` **自包含**（不 import `lib/verification-kernel.js`），语义与 D1.1 第 3–5 步一致：区间不相交 → `fail`，完全包含 → `pass`，跨越 → `undetermined`，证据缺失 → `undetermined`。样板内注释必须写明"与判定核同语义的内联版，内核接入见 v2"——样板要能被用户单独拷走。
- 模板文件：`manifest.yaml`（符合 D2）、`metrics.yaml`（指标契约，含 owner 待签位）、`sample.csv`（3 行样本）、`check.mjs`、`README.md`（十分钟步骤）。

## D7 文件归属（并行包互不重叠）

| change | story | 文件 |
|---|---|---|
| verification-scaffold-kernel | `us-vs-kernel-tri-state` | `lib/verification-kernel.js`、`scripts/probe-verification-kernel.mjs`、`docs/verification/kernel.md` |
| verification-scaffold-manifest | `us-vs-ability-manifest` | `lib/ability-manifest.js`、`schemas/ability-manifest.schema.json`、`scripts/probe-ability-manifest.mjs`、`docs/verification/ability-manifest.md` |
| verification-scaffold-providers | `us-vs-provider-contract` | `lib/verification-providers/**`、`scripts/probe-verification-providers.mjs` |
| verification-scaffold-label | `us-vs-label-signature` | `lib/ability-label.js`、`scripts/ability-label-sign.mjs`、`scripts/probe-ability-label.mjs`、`samples/verification/keys/**` |
| verification-scaffold-scan | `us-vs-domain-scan` | `lib/verification-scan.js`、`scripts/verification-scan.mjs`、`scripts/probe-verification-scan.mjs` |
| verification-scaffold-sample | `us-vs-sample-fan` | `samples/verification/fan-axial/**`、`scripts/ability-init.mjs`、`scripts/probe-verification-sample.mjs` |

包之间禁止改对方的文件；需要跨包结构时以上面 D1–D6 的 schema 为准，不 import 对方模块（样板例外见 D6）。

## D8 探针约定（验收探针不是自证）

每个 `scripts/probe-*.mjs`：无参数跑全部场景，`--story/--scenario` 过滤单条；每条输出 `pass <story>.<scenario>` 或 `fail <story>.<scenario>: <原因>`，全部通过 exit 0，任一失败 exit 1。**每条场景至少包含一个反例**：缺证据、越界、篡改、未实现等级或不可测目标——只有 happy path 的场景不予验收。

第二条标记：机器**没有**必要时（没有引擎、没有数据库、没有浏览器），探针必须打印 `env_gated <说明>`，不得打印 `pass`。`--allow-env-gated` 只允许它在这种情况下以 0 退出（否则 CI 永远红），不改变「它没有验过任何东西」这一事实。

## D9 回执（gate receipt）· 归属 `scripts/tide-gate-record.mjs`

change 级判词的唯一写入口。回执库结构：

```jsonc
// tide-change-gates/2
{
  "schema": "tide-change-gates/2",
  "receipts": [{
    "changeId": "verification-scaffold-sample-real-engine",
    "repo": null,                       // 仓身份（台账侧），不是机器身份
    "machine": { "id": "<host>/<platform>/<arch>", "host": "…", "platform": "darwin", "arch": "arm64", "node": "v24…" },
    "settledAt": "2026-12-30T…Z",
    "verdict": "env_gated",             // pass | env_gated | fail
    "checks": [{ "id": "acceptance", "status": "env_gated", "evidence": { "items": [
      { "id": "acc-…-1", "status": "env_gated", "evidence": { "kind": "command-succeeds", "exitCode": 0, "command": "…", "gate": "env_gated", "stdoutTail": "env_gated …" } }
    ] } }],
    "source": { "runner": "tide-gate-record", "passCount": 0, "gatedCount": 2, "failCount": 0, "markedCount": 0 }
  }]
}
```

不可偏离的三条：

1. **三态**：场景态由 stdout 标记定（`env_gated` 优先，其次 `pass <story>.<scenario>`，最后退出码兜底）；回执判词 `fail` 优先于 `env_gated`，`env_gated` 优先于 `pass`。
2. **机器身份必填**：`machine.id` 缺失的回执不得写入，也不得通过 `--import` 并入（无法归属的判词等于手写证据）。
3. **键是 `(changeId, machine)`**：同机重跑覆盖自己那条；不同机器的判词并存，台账按 `pass > env_gated_pending > block` 取——只有真跑过的 `pass` 能把故事升到 verified。
