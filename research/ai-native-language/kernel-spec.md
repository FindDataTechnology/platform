# AI-native Language Kernel Specification (v1, research prototype)

> 状态：研究原型规范（`research/ai-native-language/`，不上产、不部署）。
> 对应故事：`us-ainl-compile-time-disambiguation`、`us-ainl-kernel-dialect-seam`；
> 人机同面（构造级 diff + 等价性裁定）见 `shared-surface.md`。

## 1. 目的与边界

本规范定义**内核规格语言**的最小行式语法与三类编译期硬判据：

1. **情态可判定**：同一句出现两种以上情态构造（许可 `permission` / 可能 `possibility` / 义务 `obligation`）必须报 `MODALITY_AMBIGUOUS`，列出全部候选构造；改为显式单一情态后零诊断。
2. **边界口径可判定**：比较/区间构造必须显式声明 `bound_inclusive` 或 `bound_exclusive`；未声明（`bound unspecified` 或省略）时对阈值/区间文本报 `BOUND_UNSPECIFIED`，不得按「以上/以下」字面默认解释。
3. **内核/方言分层**：方言构造经扩展点注册；方言专有概念或 `dialect` 构造出现在内核层时，报 `DIALECT_LEAK`；注册方言构造不修改任何内核规格文本。

本原型只判「构造可判定」，不判语义正确；语义正确由后续黄金样本集判。

## 2. 词法与行式语法

- 每行一条语句；`#` 到行尾为注释（双引号字符串内的 `#` 不算注释）。
- 字符串用双引号，支持 `\"` 与 `\\` 转义；未闭合字符串是带行号的语法错误。
- 缩进仅为可读性，不参与语义；解析器按行号报错，不做猜测性修正。
- 关键字与标识符大小写敏感。

```text
# 内核规格示例
clause tax.quick_deduction
  text "全年应纳税所得额超过一万元以上"
  modality permission possibility
  bound unspecified
  threshold 10000
end
```

### 2.1 顶层构造

| 构造 | 语法 | 含义 |
| --- | --- | --- |
| 子句开始 | `clause <id>` | 开始一个规格子句；`id` 由字母/数字/`_`/`.`/`-` 组成；未 `end` 即 EOF 报错带行号 |
| 子句结束 | `end` | 结束当前子句 |

### 2.2 子句字段

| 字段 | 语法 | 说明 |
| --- | --- | --- |
| 文本 | `text "<string>"` | 原始法条/解释片段；每个子句至多一次 |
| 情态 | `modality <construct>[, <construct>...]` | 构造只能取 `permission` / `possibility` / `obligation`；两个及以上即标记候选集（AST `modality.ambiguous=true`），交由检查器判 `MODALITY_AMBIGUOUS` |
| 边界 | `bound bound_inclusive` / `bound bound_exclusive` / `bound unspecified` | 省略等价于未声明；`bound_inclusive` 与 `bound_exclusive` 是显式声明 |
| 阈值 | `threshold <number>` | 单侧比较边界值；与 `bound` 一起进入 `evaluateBound` 求值 |
| 区间 | `range <low> <high>` | 双侧区间（`low <= high`）；与 `bound` 一起进入求值 |
| 方言构造 | `dialect <constructId>` | 仅方言层/已注册扩展允许；内核层出现即 `DIALECT_LEAK` |

未列出的行、未知情态构造、未知边界模式、重复字段、未闭合字符串、未闭合子句，全部是带行号与列号的 `ParseError`，**不猜测修正**。

## 3. 诊断码

| 码 | 触发 | 诊断形状 |
| --- | --- | --- |
| `MODALITY_AMBIGUOUS` | 同一 clause 的 `modality` 给出 ≥2 个构造候选 | `{code, span, message, candidates: string[], candidateSpans: [{construct, span}]}` |
| `BOUND_UNSPECIFIED` | 存在 `threshold`/`range` 或区间字面（如「以上/以下/超过/不超过/数额较大」）且 `bound` 为 `unspecified`/省略 | `{code, span, message, candidates: ["bound_inclusive","bound_exclusive"]}` |
| `DIALECT_LEAK` | 内核层出现 `dialect <id>`（未在允许方言扩展中）或已注册方言概念词出现在非方言子句 | `{code, span, message, concept}` |

### 3.1 负例自证（检查器不恒红）

- `modality permission`（或 `possibility` / `obligation`）单一构造 → 零 `MODALITY_AMBIGUOUS`；即便 `text` 字面出现「可以」，也按构造判定而非字面判定。
- `bound bound_inclusive` 或 `bound bound_exclusive` → 零 `BOUND_UNSPECIFIED`；且 `evaluateBound`：
  - `bound_inclusive`：样本等于 `threshold` 时命中（`value >= threshold`）；
  - `bound_exclusive`：样本等于 `threshold` 时不命中（`value > threshold`）。
- 通过扩展点注册方言构造后：内核规格文本**零改动**、内核检查零诊断；合法方言层（`diagnose(text, { dialect })` 且 `dialect` 构造已注册）零诊断；方言概念写进内核层则 `DIALECT_LEAK` 红并指出概念与位置。

## 4. 内核/方言扩展点

```js
import { createDialectExtension, registerDialectConstruct, diagnose, parse } from "./diagnose.mjs";

const dialect = createDialectExtension({
  name: "legal",
  constructs: [{ id: "legal.sentencing_tier", concepts: ["量刑档位", "sentencing_tier"] }],
});
registerDialectConstruct("legal.sentencing_tier", { concepts: ["量刑档位", "sentencing_tier"] });

const kernelSpec = `clause tax.quick_deduction
  text "全年应纳税所得额超过一万元以上"
  modality permission
  bound bound_inclusive
  threshold 10000
end`;
// kernelSpec 字符串不因注册方言而改变；diagnose(kernelSpec, { dialect }) === []
const dialectSpec = `clause legal.sentencing_tier.range
  dialect legal.sentencing_tier
  text "判处三年以上十年以下有期徒刑"
  modality obligation
  bound bound_inclusive
  threshold 3
end`;
// parse(dialectSpec, { dialect }); diagnose(dialectSpec, { dialect }) === []
```

- 方言构造只能经 `createDialectExtension` / `registerDialectConstruct` 声明，内核解析器与内核 spec 文本不需要知道具体方言词表。
- `diagnose` 未获得允许方言时，任何 `dialect` 字段或已注册方言概念词出现在内核子句都会报 `DIALECT_LEAK`，并在 `diagnostic.concept` 与 `diagnostic.span` 指出概念与位置。

## 5. 真实法条样本

`samples/` 下含来自个税速算表与量刑档解释的原文片段：

- `*.undisambiguated.ainl`：未消歧版本，三类诊断码（`MODALITY_AMBIGUOUS` / `BOUND_UNSPECIFIED` / `DIALECT_LEAK`）每码至少红一次；
- `*.disambiguated.ainl`：显式声明后的版本，零诊断。

命令行：

```bash
node research/ai-native-language/diagnose.mjs --samples research/ai-native-language/samples/
```

校验未消歧/消歧样本并输出 `SAMPLES-OK`（失败退非零），以此证明检查器对真实法条会红、修正后会绿。

## 6. 人机同面（构造级 diff 与裁定）

人与 AI 读写同一份 `.ainl` 规格文本：AI 修订以构造级 diff（子句 + 字段构造
`text/modality/bound/threshold/range/dialect`）呈现，人可逐构造 `accept` / `reject`，
决定留痕并合回同一 `.ainl` 语法；真实法条与对应方言规格做等价性评审时，至少产生一条需裁定的
差异并记录裁定（`equivalent` / `amend` / `escalate`），空报告判红。API、CLI 与样本见
`shared-surface.md` 与 `samples/equivalence/`。
