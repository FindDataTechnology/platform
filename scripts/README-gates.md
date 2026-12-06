# Gate scripts (闸族统一说明)

本目录的 `check-*.mjs` 是「静态不变量闸」：每条都锁定一类靠 `node --check` / 常规测试发现不了的退化（重复 key、契约常量被改、迁移整块回退、导出符号丢失、access 词表越界、新错误码未登记）。`lib/zero-output-warn.js` 不是闸，是配套的运行时助手。

统一约定（每个闸都遵守）：
- **rc**：`0` 全绿 · `1` 违约（具体项会点名） · `2` 闸自身无法判定（配置错 / 文件缺失 / 解析失败 / 扫描单位数为 0）。
- **自报扫描单位数**：每个闸在结尾打印 `[scan] ...: N <单位>`；`rc=0` 但 `N=0` 一律升级为 `rc=2`（空扫不是通过）。
- **基线来源判据**：基线钉在**被验证过的好状态**（例如 `e34ccbe19^` 的 clean 快照、已核对的常量清单），**不取 HEAD**——否则已发生的损伤会被当成「期望值」固化进去。

## 1. `check-locale-dups.mjs`

同 JSON 对象**作用域**内重复 key 的闸。`JSON.parse` 静默保留最后一个重复 key，文件能解析、所有 parity 闸仍绿，故必须扫原文。扫描**字符串感知**：字符串值里的 `"k":` 不算 key，只有「在栈顶对象 + 后接 `:`」才算；同 key 不同嵌套作用域合法。默认扫 `web/src/locales/{en,es,fr,ja,zh-CN}/common.json`，可传文件名覆盖。rc `0` 干净 / `1` 有重复 / `2` 参数或 IO/JSON 错。`--self-test` 跑 4 态（clean / 同作用域 dup / 字符串值伪 key / 跨作用域同名）。

## 2. `check-contract-constants.mjs`

锁定「承载契约的 Set/数组常量」（归属、权限范围、错误码放行表、SSRF 阻断表）：这类常量靠字面成员列表决定行为，机械合并会静默复制定义或增删成员，而没有任何测试读它们。注册表 `scripts/contract-constants.json` 逐条声明 `file`/`name`/`required`/`forbidden`/`exact`；`exact:false` 只要求 required 存在、forbidden 不出现（允许额外成员，用于白名单式），`exact:true` 还要求成员集合恰好等于 required（用于归属/边界清单，防漂移）。**同名定义数必须为 1**：重复定义 → rc `2`。rc `0` 全过 / `1` 契约违约 / `2` 解析失败。

## 3. `check-migrations.mjs`

`db.js` 里 `MIGRATIONS` 版本号**严格递增、无洞、head ≥ baseline**。整块回退删迁移时每行语法仍合法、`node --check` 也绿，只有版本连续性发现得了。基线 `scripts/migration-baseline.json`（当前 `minHead:153`，取自 `e34ccbe19^` 回退事故前的 head）；合法缺口走 `scripts/migration-gaps-allowlist.json`（`renumber` / `order` 两种豁免，陈旧豁免也会报红）。rc `0` 绿 / `1` 违约 / `2` 解析失败（找不到 MIGRATIONS 或抓到 0 个版本）。`--self-test` 覆盖合法序列、洞、head 回退、非递增、各类豁免。

## 4. `check-export-surface.mjs`

导出符号存在性闸（35 文件，含后端契约文件 + 前端 lib 与 `web/src/components/domain/*.tsx`）：基线符号从当前树消失即红，新增符号允许。基线 `scripts/export-surface-baseline.json` 锚定 `e34ccbe19^`（`9c3627702`，回退前最后干净、完整迁移的点），前端 lib（被 ≥3 文件 import）与 domain 组件已另行核对（来源 `a89645cf9`），**不取 HEAD**。`gen-export-baseline.mjs` 是基线生成器（两档：`①` 后端 12 原文件逐字保留；`②` 前端按真实 import 解析计数，不靠 `from "<stem>"` 裸 grep）。rc `0` 全部仍在 / `1` 有丢失 / `2` 基线文件缺失或不可读。

## 5. `check-domain-access.mjs`

`domains.json` 里 `access` 字段受控词表闸（openspec `gate-domain-access-vocabulary` 1.1）。合法值：`public` / `login` / `auth` / `tool` / `internal` / `none` / `web`。扫 `web/public/domains.json` 与 `facet/web/public/domains.json`，缺 `domains[]`、条目缺 `access`、`access` 越界都报红并点名文件 + entry id。词表集中在 `VALID_ACCESS` 导出，可复用。

## 6. `check-error-code-diff.mjs`

**diff-based** 闸：新增的、会进入脱敏路径（`publicError` / `publicErrorFor` / `publicCode`）的服务端错误码，必须在 `lib/error-redaction.js` 的 `SAFE_CODES` 或 `scripts/error-code-allowlist.json` 登记，否则 `publicCode` 会把它压成 `internal_error`，客户端按码分支的逻辑随之失效（`script-confirm-required` 那类 bug）。

- **域内（IN_DOMAIN）**：错误对象上 / 脱敏调用里的码，经 catch 流入 `publicErrorFor`；识别依据是按源码偏移落在脱敏调用、`Object.assign(new Error(...), {code})`、`throw ...` 区间或 `code = "x"` 赋值（字面量常与调用点相距很远，单靠 call-site 不够）。**只有域内新增未登记码会 fail**。
- **域外（OUT_DOMAIN）**：`res.json({code})` / `res.status().json({code})` 直返与 `{ok:false, code}` 结果对象，从不走脱敏；仅 `--report-out-of-domain` 时打印，永不 fail。
- 模式：默认 `git diff HEAD`（未提交）；`--staged` 查暂存；`--base REF` 查 `git diff REF...HEAD`（CI PR）；`--range A..B` 查两点 diff（**浅克隆必须用 `--range`**，`...` 在浅克隆下缺 merge-base）；`--full` 全量分域报告（基线，rc 0）；`--self-test` 用 fixture diff 验三态与域判定。历史 67 码台账在 `scripts/error-code-technical-debt.json`（仅限已有码，不豁免新码）。rc `0` 干净 / `1` 新增域内未登记码 / `2` 配置错。

## 7. `lib/zero-output-warn.js`

配套的运行时助手（dev-only 诊断，**不是闸**）：`warnIfZero({ inCount, outCount, label, expectedEmpty })` 在 `inCount>0 && outCount===0 && !expectedEmpty` 时打 `[zero-output] label: N in → 0 out`。守护的 bug 家族是「操作成功但结果错误地为空且从不报错」——假 supersede、0 候选抽取、缺失 bootstrap：错误会被修，空结果却被相信。接入点**值判据**：只放在**聚合层 / 输出驱动下游**（非空输入集合 fold/filter 之后的边界），不放到 per-item、也不放到空表的 `list*`（新 cell 返回 0 fleets 是合法空，传 `expectedEmpty:true`）；`expectedEmpty` 不得用来压真实信号。
