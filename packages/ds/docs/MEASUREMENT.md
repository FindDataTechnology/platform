# 测量：把「AI-native」变成三个数

这份文档回答一个问题：**我们凭什么说这套结构对 agent 更好？**

在它被回答之前，所有关于「契约是给 agent 的礼物」的说法都只是说法。所以这里只放能跑的东西。

## 三个指标

| 指标 | 定义 | 怎么取 | 为什么是它 |
|---|---|---|---|
| **轮次到正确** rounds-to-correct | agent 从第一版代码到 `ds lint` 全绿，需要几轮 | 每轮跑 `ds measure <file> --round N`，`clean` 首次为 true 的那一轮 | 这是 agent 的真正成本。我们所有的错误码、fix 文案、速查表，唯一目的就是把这个数压到 1–2 |
| **先验残留** priorHits | 它凭记忆写了多少个「不是契约的词」：DS007 直连底座 + DS013 未登记组件 + DS014 底层库 prop | `ds measure` 直接给 | 这一项专测「模型的 antd 先验 vs 我们的词表」这对摩擦。换底座、加别名表，效果全靠它体现 |
| **每元素决策数** decisions-per-element | 每个组件元素上作者写下的 prop 数 | `ds measure` 直接给 | 衡量「作者负担」。数值不是越低越好：0 意味着它什么都没想，也可能意味着所有东西都被默认值掩盖了；1.5–2.0 是正常的显式表达 |

只有这三个数，没有主观项。截图、体感、PR 描述都不算。

## 怎么跑

```bash
ds measure examples/agent-attempt.tsx --round 0     # 第 0 轮：agent 未看契约的初稿
ds measure examples/settings-page.fixed.tsx          # 已经全绿的代码
ds measure <某个真实页面> --round 1 --json           # 给 CI / agent 用的机器可读版
```

带 `--round` 时会追加到 `docs/measure-log.jsonl`，多轮对比直接读这个文件。

## 当前基线（round 1，2026-12-23，17 个组件，antd 6.7.4，**AST 口径**）

| 文件 | 轮次 | 组件元素 | error | 先验残留 | 残留率 | 每元素决策数 |
|---|---|---|---|---|---|---|
| `examples/agent-attempt.tsx`（模拟模型凭 antd 记忆写） | 1 | 15 | **11** | **5** | **33%** | 1.00 |
| `examples/settings-page.fixed.tsx`（符合契约） | — | 13 | **0** | **0** | 0% | 1.69 |
| `examples/settings-page.tsx`（红样本，故意违规） | — | 10 | 10 | 3 | 43% | 0.86 |

`agent-attempt.tsx` 的 11 个 error 分布：DS014×4（`type="primary"`、`danger`、`dataSource`、`visible`）、DS006×3、DS007×1、DS011×1、DS002×1、DS001×1。

**口径变更（round 0 → 1）**：lint 引擎从正则换成 TS AST。round 0 的 13 error / 47% 里，有 2 条是
`Form`/`Space` 从 `antd` import 却被 DS013「未登记组件」误报（它们本就是底座组件，DS007 已覆盖），
换 AST 后不再误报。同一样本：正则 13 error → AST 11 error；注释/字符串里贴示例代码的假阳性从 3 条降为 0。

**这份基线必须带着三个诚实的限定读：**

1. 它是**我写的**模拟稿，不是真 agent 跑出来的。它证明了「判据能测出先验残留」，不能证明「真 agent 会残留 33%」。33% 还是 10%，要等真实 agent 跑一轮才知道。
2. 样本只有一页、15 个元素，没有统计意义，只有方向意义。
3. 残留率高的一个直接原因是**我们的词表和 antd 的差得远**（`type` vs `variant`、`dataSource` vs `rows`、`visible` vs `open`）。这正是加 DS014 + 别名翻译表的原因：不是骂模型，是承认它只会说它见过的词，然后把翻译这件事交给工具，而不是靠提示词。

## 判据

- 目标值：**轮次 ≤ 2**、**残留率 ≤ 15%**、**每元素决策数 1.2–2.0**。
- 达不到就说明「契约」还没起到作用，此时加组件、加文档都没用，要先修错误码文案与别名表。
- 真实页面的测量必须在**拿到技术栈后**、拿一个存量页面做；在那之前这里的所有数字都只能算自测。

## 已观测到的两个摩擦（有实证）

1. **底座 DOM 不是稳定 API**：antd v6 把 `.ant-select-selector` 改成 `.ant-select-content`，任何依赖内部类名的自动化在 major 升级时都会断。测量脚本只读 lint 输出，不读 DOM，因此不受影响——这是刻意的。
2. **闸门自己的假阳性**：`ds add`（脚手架）会在 `scripts/cli.mjs` 里写一行 `import ... from "antd"` 的模板文本，被 DS007 误判成「业务代码直连底座」。修法是把 `scripts/`、`generated/`、`behavior/src/` 排除出扫描（前两个是工具链与生成物，第三个只依赖 Zag），规则意图是「业务不得直连」，不是「全文不许出现 antd 这个词」。**判据要能被解释，否则它会先拦住自己人。**
