# Design: gate-command-shell-dialect

## Context

`pack-dashboard-lint-fix` 的判据写成 `! grep -q 'hasOwnProperty.call(files' lib/pack-dashboard-spec.js`
（表达「不应有残留」），交付完全合格，卡却 blocked。原假设归因于 shell 方言（`sh -c` 不认 `!`）。

2026-12-12 实测（`notes/patch-1797055915.md` §1–2）把这个假设推翻了：

- `/bin/sh` 是 bash 3.2（POSIX 模式），`! grep -q …` → `rc=0`；`dash` / `busybox ash` 同样把 `!` 作保留字。
- 真实评测器 `evaluateAcceptance`（`facts.runCommand=true`）对 `! …` 判 **pass**。
- 缺陷在**进 shell 之前**：js-yaml 把行首 `!` 当** tag 指示符**消费，`command: ! grep -q 'x' f`
  解析成 `command: "grep -q 'x' f"`。取反消失，判据反转 → 合格交付判 `fail`。
- 同一命令加引号（`command: "! grep -q …"`）解析正确、判 `pass`：反证问题在 YAML 拼写，不在 shell。

2026-12-12 审核（`notes/review.md` M1）又证明：这只 `!` tag 有**多种自然拼写**都被吞，
只拦同行等于漏一半——长命令换行书写很常见：

| 拼写 | 原文 | 解析结果（实测 node v26.13.0 / js-yaml 4.3.2） |
|---|---|---|
| 同行 | `command: ! grep -q x f` | `grep -q x f` |
| 换行 | `command:` ⏎ `  ! grep -q x f` | `grep -q x f` |
| flow | `{command: ! grep -q x f}` | `grep -q x f` |
| dash+换行 | `- command:` ⏎ `    ! grep -q x f` | `grep -q x f` |
| anchor | `command: &a ! …`（含分行 / 中间隔注释） | `…`（`!` 消失） |
| 显式键 | `? command` ⏎ `: ! …` | `…`（`!` 消失） |

同轮审核的两次打回还证明：**列举拼写这条路本身在漏**——第二轮补了换行/flow，第三轮又发现
anchor 与显式键；同时注释行、块标量正文、跨行引号值被正则误报。结论：守卫改为向解析器本身取证（D1）。

## Goals

1. 被 YAML 吞掉 `!` 的判据**不能再静默反转**（任一可写出的拼写）：变成注册期具名错误，错误行号指向 `!` 所在行。
2. 方言前提（POSIX `!` 可用）有测试钉着，executor 退化时先红在测试上，不红在卡上。
3. 引号写法可正常使用——不因为堵漏而砍掉「否定式判据」这个合法表达。
4. 同一机制的第二条真实车道（`acceptance.yaml`，审核 S3）一并接上同一守卫。
5. 合法容器（引号值 / 块标量 / 注释）不误伤——守卫不得比缺陷本身更宽。

## Non-Goals

- 不把 executor 从 `sh` 换成 `bash`：修不了本缺陷（`!` 在 YAML 层就没了），还扩大对 bash 的依赖。
- 不引入 `shell: true` / `execSync` 拼接：现有 `execFileSync("sh", ["-c", target])` 不开第二个注入面。
- 不改 `unknown` 语义：`sh` 缺失仍是 `null → unknown`（`err.code === "ENOENT" && !err.status`），已是 fail-closed。
- 不手写 YAML 词法分析器，也不用正则枚举拼写：几何由解析器自报（D1），本 change 只认「裸 `!` tag」。

## Decisions

**D1 —— 守卫看解析过程，不看解析结果。**
`normalizeAcceptanceEntry`（`server/tide-task-plan.js`）拿到的是解析结果，此时被吞掉的 `!`
与「本来就没有 `!`」字节相同，无法区分；`validateTaskPlan` 同理。证据只存在于解析**过程中**，
所以 `findUnquotedBangCommand(text)` 用 js-yaml 的 `listener` 钩子观察每个节点解析后的 `tag`：
裸 `!` 是 YAML 的**非特定 tag**，js-yaml 对它直接跳过类型解析、把值原样交出——于是
「节点 tag === `!`」与「这个值被吞掉了 `!`」是同一件事，与书写几何无关。

命中即返回首个 `!` 的**证据行**（`!` 所在行，换行拼写是下一行）与原文；两条车道据此具名拒绝
（`acceptance_bang_unquoted`）。错误在**派发前**出现，不必等一轮 gate 才暴露。

**D1a —— 不枚举拼写。** 前两轮用正则枚举「同行 / 换行 / flow / compact dash / 引号键 / 冒号空格」，
每轮都被审核找到新形态：M1 的 `&anchor` 与显式键 `? command` 静默通过（S1），同时注释行、块标量正文、
跨行引号值被误报为 bang（M1）。`listener` 观测的是解析器**实际解析了什么**，所以这些类一次消失：
不存在 tag 的地方（引号标量、块标量正文、注释）永不触发，任何能写出裸 `!` tag 的几何都必然触发。

**D1b —— `!` 之后有内容的不是本缺陷。** `!Ref` / `!!str` 是**具名** tag（`state.tag` 不是 `!`），
`!=` 甚至不是合法 YAML（保留既有 `yaml_invalid`）。只有裸 `!` 才会被吞掉值。
残余风险：`listener` 若在未来 js-yaml 版本消失，finder 会静默返回 `null`——因此 refused 表是
**pin 测**：解析器不再吞 `!` 或不再发事件，测试先红，不红在卡上。

**D1c —— 定位不到的 tag 也 fail-closed。** 若 listener 报了 `!` 但文本扫描（跳过空白/注释/`&anchor`）
找不到偏移，回退到 listener 给的 0-based 行号；两者都无则按无命中处理（此时调用方的 `yaml_invalid` 接管）。

**D2 —— executor 保持 `sh -c`，用 pin 测钉方言。**
`!` 是 POSIX 保留字，`sh -c` 是正确执行环境；提案原「钉 bash -c」那条**删除**。
方言假设不是靠注释保住的，是靠一条断言：`spawnSync("sh", ["-c", "! grep -q __absent__ /etc/hosts"]).status === 0`。
executor 一旦被换成不认 `!` 的实现，这条先红。

**D3 —— 错误形态：注册期具名拒绝，不是 gate 期 unknown。**
`unknown` 的语义是「判不了，谁也不许当通过」。这里不是判不了，而是**写法本身会让判据指向反面**——
属于 plan 缺陷，作者必须改。放在注册期还省掉一整轮 dispatch → gate 的往返。
`unknown` 只保留给「shell 跑不起来」这一真实不可判。

**D4 —— 引号写法保持一等公民。**
`"! grep -q …"` 合法、判 pass；测试里用同一个 target 在「无残留 / 有残留」两份文件上分别判
pass / fail，证明取反方向真的生效（否则「修好」只是把判据改成了恒真）。

**D5 —— 第二车道 `acceptance.yaml` 接同一守卫（审核 S3）。**
`lib/story-evidence-decl.js::readAcceptanceDecl` 走同一个 js-yaml、拼 `command:`，同形反转。
它 import `findUnquotedBangCommand`（lib → server 的 import 在本仓已是既有形态，如
`lib/builder-taxonomy.js`、`lib/fd-bot-binding.js`），解析前拒绝、返回既有错误形状
`{ok:false, errors:[{code:"acceptance_bang_unquoted", path, message}]}`。一个守卫、两条车道，不复制正则。

## Risks

| 风险 | 处置 |
|---|---|
| 误伤：`!` 出现在注释、块标量正文或引号值里 | 守卫看的是解析后的节点 tag；这些容器不产生 tag，测试逐类钉住（legal 表） |
| 换行拼写的行号 | 报 `!` 所在行（下一行），不是键行；错误消息带原文，作者能定位 |
| 一个合法用途：作者真想跑 `!` 开头的非 POSIX 命令 | 加引号即可，语义不变（D4 已用测试钉住） |
| `listener` 是 js-yaml 内部钩子，未来版本可能移除 | refused 表是 pin：解析器不再吞 `!` 或不再发事件时测试先红（D1b） |
| 第二车道在 lib，跨了 server 边界 | 同一机制、同一错误码；lib → server import 有既有先例（D5）；测试在 server 车道（`server/*.test.js`）覆盖两条车道 |
| 裸 `!` 出现在非 `command`/`target` 字段（如 `expect: ! …`） | 同样具名拒绝：被吞掉的值在任何字段都是作者笔误，且真实数据 0 命中（D1c 定位失败仍 fail-closed） |

## Migration

无数据迁移。已存在的 `tasks.yaml` / `acceptance.yaml` 里没有未引号 `!` 判据（2026-12-12 全仓
1137 个 yaml 扫描命中 0；40 个真实 plan 39 个正常加载、唯一失败是基线同红的 `yaml_invalid`），
所以守卫上线当天不会拒绝任何在途 plan；它只拦下一位作者把同样的坑再踩一次。
