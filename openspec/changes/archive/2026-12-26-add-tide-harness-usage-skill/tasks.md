# Tasks: add-tide-harness-usage-skill

> 本文件是 `tasks.yaml` 的人读投影；派发器只读 `tasks.yaml`，勾选不构成完成。
> 判据以蓝图故事 `us-tide-harness-usage-skill` 的 A1/A2/A3 为准。

## 1. 工件与闸

- [x] 1.1 **pack 内容：矩阵 + 一页式入口技能 + 七份 SKILL.md 指针 + manifest/README + 技能面三表**
  - 矩阵落 `packs/tide-guide/skills/tide-dispatch/references/harness-matrix.md`（基线见
    `notes/harness-matrix-draft.md`）：四值表、两个凭证陷阱、豆包模板
    （`ACP_STARTUP_TIMEOUT_MS=120000` + 1 行探活）、跨 harness 续跑、卡死三态、fable 红线。
  - 新技能 `tide-harness-usage`（SKILL.md ≤60 行 + `references/usage-internals.md` 用法事实总表）。
  - 六份既有 SKILL.md 尾行追加矩阵指针；`tide-onboard`/`tide-dispatch` 标「必读」，
    onboard 措辞不含 `references/` 子串。
  - `manifest.json` 1.7.0 + `skills[]` + `i18n.en.skills`；README 树与版本约定；
    `scripts/tide.test.mjs` 的 LIMITS/REFERENCES/need 三表与版本断言。
  - 验证：`node --test scripts/tide.test.mjs`；`node scripts/check-tide-skill-sync.mjs --installed "$(mktemp -d)" --fix` 后再判。

- [x] 1.2 **机检闸 `scripts/check-tide-usage-matrix.mjs` + 单测**
  - 派生合法名（`LOCAL_ACP_HARNESSES` + `CHAT_DEFAULT_HARNESS` + acp 别名），判覆盖、
    豆包启动宽窗、fable 红线、每个 SKILL.md 引用；派生失败 rc=2。
  - `--self-test`：基线绿 + 五条负例（删 harness 行 / 删启动宽窗 / 删 fable / 删技能指针 /
    注入第三台 ACP harness）逐条必红。
  - 验证：`node scripts/check-tide-usage-matrix.mjs --self-test`；
    `node --test scripts/test-check-tide-usage-matrix.mjs`；`node scripts/check-tide-usage-matrix.mjs`。

- [x] 1.3 **CI gates job 接线**
  - 验证：`python3 -c "import yaml;yaml.safe_load(open('.github/workflows/ci.yml'))"`；
    grep 到 `check-tide-usage-matrix.mjs --self-test`。

## 2. 审核与验证

- [x] 2.1 **review**：逐条对拍 delta 与实现（6 Requirements 每条 ≥1 Scenario；矩阵每条陷阱带
  文件:行锚点；负向自证用例在测试文件里可 grep；行数预算仍绿）。
  - 验证：`node --test scripts/test-check-tide-usage-matrix.mjs`；`node --test scripts/tide.test.mjs`。

- [x] 2.2 **verify（A1 + A3 机检半）**：strict、闸自证 + 真树、技能树可无损物化、
  A3 条款可 grep。
  - 验证：`openspec validate add-tide-harness-usage-skill --strict`。

- [x] 2.3 **verify（A2，env-gated）**：按矩阵豆包模板原样执行（`ACP_STARTUP_TIMEOUT_MS=120000`，
  先 1 行探活再发任务），证据落 `notes/`：`DOUBAO_OK`、正式回合产物、无 fable。
  - 验证：`grep -rq "DOUBAO_OK" openspec/changes/add-tide-harness-usage-skill/notes/`。

## Out of scope

- 不真跑豆包回合（2.3 为 env-gated，留给有登录态与余量的波次）；不改 facet CLI/server；
  不改 fleet-packs 角色包；不把矩阵复制进每个技能。
