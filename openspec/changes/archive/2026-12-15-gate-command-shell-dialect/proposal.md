---
story: none
story_exempt_reason: "gate 判据执行环境的方言缺陷——机制面"
---

# Proposal: gate-command-shell-dialect

## Why（F6）

pack-dashboard-lint-fix 卡的判据 `! grep -q …` 在 gate 里判不了 → 卡 blocked，而实际交付已满足全部判据。
**判据被反向执行了**：写的是「不应有残留」，判的是「有残留才算过」。

> 2026-12-12 更正（原假设已被实测推翻，证据见 `notes/patch-1797055915.md` §1–2）：
> 原写「sh -c 不认 bash 的 `!` 前缀」——**假**。`!` 是 POSIX 保留字，bash / dash / busybox ash 都实现；
> 本机 `/bin/sh -c '! grep -q …'` → `rc=0`（`server/gate-command-shell-dialect.test.js` case 11 持续钉住），
> 真实评测器对同样的命令判 `pass`。
> **真机制：YAML 把 `!` 当 tag 吃掉。** js-yaml 解析 `command: ! grep -q 'x' f` 得到
> `command: "grep -q 'x' f"` ——`!` 在进 shell 之前就消失了，判据因此反转。

## What Changes

1. **判据写入面（两条车道）**：`tasks.yaml`（`server/tide-task-plan.js::loadTaskPlan`）与
   `acceptance.yaml`（`lib/story-evidence-decl.js::readAcceptanceDecl`）里，被 YAML 吞掉 `!` 的
   判据值在**取用解析结果之前**被显式拒绝，错误码 `acceptance_bang_unquoted`，提示改写为整串加引号
   `command: "! grep -q …"`。守卫必须看**解析过程**而不是解析结果——解析后 `!` 已不存在，
   一个被吞掉的取反命令和一个本来就不取反的命令字节相同，解析后无从分辨。
2. **由解析器自己举证，不再枚举拼写**（2026-12-12 审核 M1/S1：列拼写的正则在两轮里持续漏拦与误伤）。
   `findUnquotedBangCommand` 用 js-yaml 的 `listener` 钩子观察每个节点解析后的 tag：裸 `!` 是
   **非特定 tag**，一旦出现必然意味着值被吞掉。实测覆盖全部拼写——同行 `command: ! …`、键后换行、
   flow 映射、`- command:` + 换行、compact dash、引号键、冒号前空格、`&anchor`（同行 / 分行 /
   中间隔注释）、显式键 `? command` / `: ! …`、跨行 plain 标量；且在**不存在 tag 的地方永不触发**——
   单双引号值、跨行引号值、块标量 `|` / `>` 正文、注释行、值中间的 `!`、`!!str` 显式标准 tag。
   `!=` 本身就不是合法 YAML，保留既有 `yaml_invalid`（不误标成 bang）。
3. **执行为方言面**：维持 `sh -c`（`facet/acceptance/acceptance.js:189`）。
   `!` 是 POSIX 语法，**不需要钉 bash -c**；换 bash 修不了本缺陷，只会扩大依赖面。
   方言前提用一条 pin 测（`sh -c '! …'` 必须退出 0）钉住，executor 若退化先红在测试上。
4. **错误形态**：不是「方言不支持 → unknown」，而是**注册期具名拒绝**（fail-closed 且指向作者）。
   `unknown` 只留给「shell 本身跑不起来」（`ENOENT` → 现行为已是 `null` → unknown，不改）。

## Capabilities

无 spec 级能力变更（`skip_specs: true`）：改的是一个校验点、一条守卫与一条测试，不改对外契约形状。

## Impact

- `server/tide-task-plan.js` —— 新增 `findUnquotedBangCommand`（观察 js-yaml `listener` 的 tag）+ `loadTaskPlan` 取用前守卫。
- `lib/story-evidence-decl.js` —— `readAcceptanceDecl` 调用同一守卫（review S3：同一机制的第二条真实车道，`acceptance.yaml`）。
- `server/gate-command-shell-dialect.test.js` —— 6 组测试：红（全部被吞拼写具名拒绝，前提先断言）/ 绿（合法容器不触发 + 引号版两态 pass→fail）/ pin（`sh -c '! …'` rc=0 + listener 存在）/ 第二车道。
- `facet/acceptance/acceptance.js` —— **不改**（决策 D2，理由见 `design.md`）。
- 既有 plan / 声明不受影响：全仓 1137 个 yaml 文件 `findUnquotedBangCommand` 命中 0；40 个真实 `tasks.yaml` 无一被 `acceptance_bang_unquoted` 拒绝（2026-12-12 实测，唯一拒绝 `ledger-repo-repoint` 是基线同红的 `yaml_invalid`）。

## 判据

- 被 YAML 吞掉 `!` 的 plan（任一所测拼写）→ `loadTaskPlan` 抛 `TaskPlanError`，`errors[0].code === "acceptance_bang_unquoted"`，消息带**证据行**行号——行号必须是 `!` 所在行（换行拼写是下一行，不是键行）。
- 引号版 `command: "! grep -q …"` → 正常加载；同一条命令在「无残留」文件上判 `pass`、在「有残留」文件上判 `fail`（证明取反方向仍在，没有改成恒真），见 case 10。
- 与 pack-dashboard-lint-fix 卡同形命令（`node -e` 等价物，真 plan + 真评测器）→ 正常判 `pass`（`tmp/verifier-m1-probe.mjs`）。
- `sh -c '! …'` → rc=0（方言 pin，case 11）。
- `acceptance.yaml` 车道同形拒绝：`readAcceptanceDecl().errors[0].code === "acceptance_bang_unquoted"`；引号版正常取到带 `!` 的 `target`（case 12）。
- 合法容器（单双引号 / 跨行引号 / 块标量 / 注释 / 值中 `!` / `!!str`）**不触发**且原值完整加载。
