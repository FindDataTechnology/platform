# ac-oct-2 allowlist 提案（人确认后才进蓝图）

- 时间：2026-12-12（波次 bl-facet-plugin-host）
- 判据：`test/facet-plugin-host.test.mjs::ac-oct-2 判据` —— 作用域内 `hosted|isCloud|PAAS_MODE`
  的命中必须逐行在 `product-blueprints/facet-core.yaml::allowlist` 里分类。
- 现状：**红**。6 处命中不在 allowlist 里，全部来自**别的 lane**，不是本 change 的代码。

## 一、事实（可复跑）

```
$ node --test --test-name-pattern="ac-oct-2" test/facet-plugin-host.test.mjs
✖ ac-oct-2 判据：作用域内没有新增命中，每一处存量命中都被蓝图逐行分类
  actual: [
    'facet/index.js:53: // beats in-route gate (facet-board-hardening D1): a hosted facet must answer',
    'facet/index.js:307: // so a hosted deployment has no handler at all (404) and a mistaken second',
    'facet/tide-human-board.js:65: return { available: false, reason: posture.reason ?? "hosted_posture" };',
    'facet/tide-human-board.js:75: * hosted face. An injected posture always wins.',
    'facet/tide-intervention-routes.js:11: // handler unless `posture.localMode === true`. A hosted deployment must not',
    'facet/tide-intervention-routes.js:201: * hosted branch, so this is the second wall (never the only one).' ]
```

来源单一：`git blame` 六行全部指向 **`ca9d6343e`**（`tide(bl-add-human-tide-board--2.1)`，
2026-12-12 20:32，author collector）。该提交**不在**前几轮审核基线 `cf8ea6a27` / `3f24850a3` 里，
但**在**本卡基线 `5cec4b1da` 里：

```
$ git merge-base --is-ancestor ca9d6343e cf8ea6a27   → rc=1（不在）
$ git merge-base --is-ancestor ca9d6343e 5cec4b1da   → rc=0（在）
```

所以这是**基线 rebase 带进来的漂移**：上一轮审核跑出 31/31 绿时的树里没有这 6 行，
本 change 的代码一行也没有引入宿主词（`facet/plugin-host.js` / `lib/plugin-contribution-spec.js`
零命中，判据第 ③ 段仍然绿）。

## 二、分类提案（6 条，均为 ③ 同形异义，0 条功能分支）

| 文件 | 行 | 原文 | class | 为什么不是功能分支 |
|---|---|---|---|---|
| facet/index.js | 53 | `// beats in-route gate (facet-board-hardening D1): a hosted facet must answer` | doc-comment | 注释，解释「路由不挂」而非按宿主分叉 |
| facet/index.js | 307 | `// so a hosted deployment has no handler at all (404) and a mistaken second` | doc-comment | 同上 |
| facet/tide-human-board.js | 65 | `return { available: false, reason: posture.reason ?? "hosted_posture" };` | declared-value-check | 按 posture 值回报原因字符串，不选代码路径 |
| facet/tide-human-board.js | 75 | `* hosted face. An injected posture always wins.` | doc-comment | 注释 |
| facet/tide-intervention-routes.js | 11 | `// handler unless `posture.localMode === true`. A hosted deployment must not` | doc-comment | 注释 |
| facet/tide-intervention-routes.js | 201 | `* hosted branch, so this is the second wall (never the only one).` | doc-comment | 注释 |

可直接粘贴的 YAML（`allowlist:` 块内，任意位置；check ① 只要求原文还在原处）：

```yaml
  - file: "facet/index.js"
    text: "// beats in-route gate (facet-board-hardening D1): a hosted facet must answer"
    class: "doc-comment"
  - file: "facet/index.js"
    text: "// so a hosted deployment has no handler at all (404) and a mistaken second"
    class: "doc-comment"
  - file: "facet/tide-human-board.js"
    text: 'return { available: false, reason: posture.reason ?? "hosted_posture" };'
    class: "declared-value-check"
  - file: "facet/tide-human-board.js"
    text: "* hosted face. An injected posture always wins."
    class: "doc-comment"
  - file: "facet/tide-intervention-routes.js"
    text: "// handler unless `posture.localMode === true`. A hosted deployment must not"
    class: "doc-comment"
  - file: "facet/tide-intervention-routes.js"
    text: "* hosted branch, so this is the second wall (never the only one)."
    class: "doc-comment"
```

## 三、为什么实施岗不直接写蓝图

`product-blueprints/facet-core.yaml` 头部第 3-5 行：

> 三条进入通道：AI 共创产草稿 → 人采用；人直接改本文件（strict 机检兜底）；
> agent 提议进提案箱，人确认后才写入。**人确认是唯一写门。**

所以本文件只做提案；**写门在人**。提案落 notes 而不是蓝图，与
`notes/open-issues-2026-12-12.md` §1 的处理一致（那条也说明了「判据词面会误伤」）。

## 四、解除条件

1. 人（或经人确认的提案岗）把上面 6 条加进 `product-blueprints/facet-core.yaml::allowlist`；
2. 复跑 `node --test test/facet-plugin-host.test.mjs` → 34 pass / 0 fail。

替代方案（若人判断「跨 lane 漂移不该由本 change 的判据兜」）：把 ac-oct-2 的第 ② 段
（全作用域 hits ⊆ allowlist）改成只对**本 change 改动面**（`facet/plugin-host.js`、
`lib/plugin-contribution-spec.js`、`facet/index.js` 中本 change 触碰的行）求值——
那等于改判据本身，需要新 change，不在本波次授权内，故只登记不实施。
