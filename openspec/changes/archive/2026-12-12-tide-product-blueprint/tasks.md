# 任务：tide-product-blueprint

- [x] 1.1 提案岗起草 product-blueprints/tide.yaml v1（8 组故事，判据指向真实判据物） — **verify**: blueprint --strict + changes --strict 双绿
  - 验证（2026-12-12，实施卡 bl-tide-product-blueprint--1.1）：`node scripts/check-product-blueprint.mjs --strict` → exit 0（`product-blueprints/tide.yaml: OK — 8 story(ies), version 1`，其余 4 文件亦 OK）；`node scripts/check-product-blueprint.mjs changes --strict` → exit 0（`✔ strict 通过`）
  - review（逐条对拍 acceptance 与真实判据物）：`tide list --wave … --json`（taskId/changeId/kind/status/fileWhitelist/acceptance，卡数与 status 一致）、`tide show … --json`（runCwd/changeId/status/events，含 task.claimed 与 transition）、`tide budget status --json`（db/free/limits/refusals，含 bl-tide-portable-onboarding--2.1 reason=max-new-per-hour 真实拒绝）、`tide admit --change expose-tide-merge-admission --json`（exit 0，三行齐备）、`tide admit --change tide-product-blueprint --json`（exit 1，missing 含 review/verify）、`node scripts/tide-regate.mjs … --dry-run --json`（dryRun=true、settled=null、四检 ci/acceptance/file-whitelist/openspec）、`openspec/changes/merge-steward-lane/notes/verify-1797015342512.md`（verdict/checks/reproduce 齐备）、`tide blueprint list`（tide 8 故事逐条 status/changes 数）与 `tide blueprint board --out`（exit 0 落 JSON）
  - review 负向对照（在台账副本上执行，未污染生产台账）：`tide review-state bl-expose-tide-merge-admission--2.1 --verdict fail --reasons …` → exit 1、落库 verdict=block；随后 `tide admit --change expose-tide-merge-admission` → exit 1、missing=`bl-expose-tide-merge-admission--2.1:review`，证明「review 卡缺 pass 会让合并门真红」
  - 规格校验：`openspec validate tide-product-blueprint --strict` → exit 0（`Change 'tide-product-blueprint' is valid`；.openspec.yaml 声明 skip_specs: true，零 delta 合法）
  - 补正（2026-12-12 续跑，review 驱动，判据对齐真实判据物）：① 任务状态补 `failed/cancelled`（`lib/wave-ledger.js::TASK_STATES` 九态）；② `tide-regate` 退出码补 `2=用法错误`、`3=运行时异常`（`scripts/tide-regate.mjs:269/:274`）；蓝图 `version 1→2` 并追加 history。复跑：`node scripts/check-product-blueprint.mjs --strict` → exit 0（`tide.yaml: OK — 8 story(ies), version 2`）；`node scripts/check-product-blueprint.mjs changes --strict` → exit 0（`✔ strict 通过`）；收敛探针 `probeDeliverable` → `observed=true`、`files=["product-blueprints/tide.yaml"]`（commits=0，未提交）

- [x] 2.1 审核岗逐条对拍蓝图 acceptance 与真实判据物（不只做字符串命中） — **verify**: 每条判据物在仓内可定位 + 至少一条负向对照真红
  - 判据物定位（2026-12-12，实施卡 bl-tide-product-blueprint--1.1）：`lib/wave-ledger.js:794` `TASK_STATES` 九态含 `failed/cancelled`；`scripts/tide-regate.mjs:269` 退出码 0/1/2、`:274` 退出码 3；`~/.facet/tide.db` 存在（6.7 MB）；`openspec/changes/merge-steward-lane/notes/verify-1797015342512.md` 存在；`tide` 二进制在 PATH（`/opt/homebrew/bin/tide`），子命令 `status`/`budget status`/`list`/`show`/`admit`/`review-state`/`dispatch`/`blueprint` 均在 help 中列名
  - 负向对照（真实台账，只读）：`tide admit --change tide-product-blueprint --json` → **exit 1**、`ok=false`、missing=`["bl-tide-product-blueprint--1.1:gate","bl-tide-product-blueprint--2.1:review","bl-tide-product-blueprint--3.1:verify"]`——缺 review/verify 真会红，不是空口
  - 正向对照（真实台账，只读）：`tide admit --change expose-tide-merge-admission --json` → exit 0、`ok=true`、`missing=[]`
  - live gate 对照：`node scripts/tide-regate.mjs bl-tide-product-blueprint--1.1 --dry-run --json` → exit 2、`verdict=unknown`、`dryRun=true`、`settled=null`、checks=`file-whitelist:pass ci:unknown acceptance:pass openspec:pass`——四项齐、unknown 不折算 pass
  - 判据口径提醒：`admit` 必须**不经管道**取退出码（`cmd >f 2>e; echo $?`），管道会把 `$?` 换成 `tail` 的退出码（本次实撞两次）
  - acceptance 字符串核对：`product-blueprints/tide.yaml` 含 `sqlite3 ~/.facet/tide.db`（us-tide-verify-evidence-not-verdict A2）

- [x] 3.1 验证岗重跑双 strict 并留输出 — **verify**: 两条命令均 exit 0
  - `node scripts/check-product-blueprint.mjs --strict` → exit 0，逐文件 OK：`tide.yaml: OK — 8 story(ies), version 2`，career/facet-core/tide-dashboard/yizuo 亦 OK，尾行 `✔ strict 通过`
  - `node scripts/check-product-blueprint.mjs changes --strict` → exit 0，`✔ strict 通过`；本 change 的 `story: none` + `story_exempt_reason` 生效（输出中未对本 change 报 `STORY_DECLARATION_MISSING`）
  - `openspec validate tide-product-blueprint --strict` → exit 0（`Change 'tide-product-blueprint' is valid`；skip_specs 零 delta 合法）
  - 备注：`changes --strict` 对他仓现存 21 条 `story: none` 豁免打印 WARN 审计行，未升错误、退出码仍 0；非本 change 引入，不属本卡白名单范围
