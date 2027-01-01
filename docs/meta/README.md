# docs/meta — 元层记录（Meta 层）v0

元层不是 Tide 的产品能力，而是 Tide 之上「为各领域构建与维护校验底座」的方法论层（Meta Team 的工作面）。它记录路线迭代本身，**复用 Tide 同一套五类一等公民与 `tide-commitment/v0` 词表**：

| 元层公民 | 对应 Tide 词表 | 是什么 |
|---|---|---|
| meta Spec | `spec:<capability>` | 元层承诺，正文在 `docs/meta/specs/<capability>.md`（例：`spec:meta-paradigm`） |
| meta Change | `change:meta-<slug>` | 一次路线迭代（猜想 → 规范约束 → 判定 → 反例 → 迭代规范） |
| meta VerifyCondition | `vc:<iteration>/<key>` | 该迭代宣称可判定的点，必须可执行（`kind: command` 等） |
| meta Evidence | `ev:sha256:<12hex>` | 真实命令跑出来的读数（内容寻址，只追加） |
| meta Decision | `dec:<iteration>/<n>` | 元层裁决（approve / reject / …） |

## 目录约定

- `docs/meta/specs/<capability>.md` —— meta Spec 正文（一个 capability 一份）。
- `docs/meta/records/<YYYY-MM-DD>-<slug>.json` —— 一条 meta 五段链，形状同 `tide-commitment/v0`，可用 `node scripts/tide-commitment-chain.mjs --file <json>` 机检。
- `docs/meta/records/<YYYY-MM-DD>-<slug>.md` —— 同一条链的人读复盘（猜想 / 规范约束 / 判定 / 反例 / 规范迭代）。

## 硬约定（由 `node --test test/tide-meta-records.test.mjs` 强制）

- 每条记录 MUST `lintChain(doc).ok === true`（A1–A12 全过，五段齐全）。
- `change.id` MUST 形如 `change:meta-<slug>`；`change.specs` 里的每个 `spec:<capability>` MUST 有 `docs/meta/specs/<capability>.md`。
- 每条 `.json` MUST 配一份同名 `.md` 复盘；若挂 `context.tideChanges`（Tide change id 列表），每个 id MUST 存在于 `openspec/changes/<id>/`。
- 元层 Evidence 只记真实跑过的命令（`run_id` / `reproduce` / `at`），不补造；worktree dirty 必须在 `note` 写明。
- 引用 Tide 对象只按 ID 引（`change:<id>` / `ev:sha256:...`），不复制正文。

## 什么时候写一条

路线每完成一步（或一次被用户接受的规范修改）写一条；反例属于该记录的「反例」节，写回规范时同步改 meta spec。