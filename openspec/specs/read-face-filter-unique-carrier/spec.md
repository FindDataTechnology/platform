# Read-face filters must prove no unique carrier is dropped

## 背景（2026-12-12，七个实证实例）

tide 一夜抓到七个同族缺陷，共性：**读面/执行面的「看似安全的过滤把真实数据丢掉，且不报错」**：

| # | 实例 | 被丢的东西 |
|---|---|---|
| 1 | review 只读最新波 | 旧波 verdict 行 |
| 2 | board 只读 lane 自报 | 审核判词 |
| 3 | task 行只读最新波 | 老波 implement/verify 卡 |
| 4 | acceptance 相对路径 | 跨仓 lane 的执行（module-not-found→fail） |
| 5 | 归档拷贝对账 | 已 done 的任务勾选 |
| 6 | regate ESM 里 require() | 归档 acceptance.yaml（catch 吞 ReferenceError） |
| 7 | merge 卡整卡跳过 | **story 场景证据的唯一载体** |

## Requirement

任何读面/执行面的过滤（skip/continue/return-null/只取最新）在合入前 MUST 证明：
被过滤对象中不存在**唯一承载者**（unique carrier）——某条数据只可能出现在被过滤的那一类对象里。

判定方法（最小充分）：
1. 列出被过滤对象的类别（卡 kind、波状态、文件位置）；
2. 对每一类问「这条数据有没有别的地方会产出」；
3. 若答案是「没有」，过滤器 MUST 先抽取承载数据再跳过（F28 的修法），或扩展过滤条件使其不命中承载者。

反例纪律：`catch { return null }` 形态的防御必须至少记录一次触发（或区分「输入不存在」与「读取出错」）——
F27 的 ReferenceError 被裸 catch 吞掉，两个月内无人发现，直到真数据三连验证才暴露。

## Scenario

- **given** 一个按卡类别跳过的读面（如 merge 卡）
- **when** 该类别是某类数据的唯一产出点（story 场景声明只在 merge 卡的 acceptance 里）
- **then** 过滤器必须收编该数据后跳过，不得整卡 continue——判据=board story evidence 非空（F28 真数据回放）

- **given** 一个 try/catch 包裹的读路径
- **when** 读路径内部抛错（模块加载、路径解析）
- **then** catch 必须区分「不存在」（正常返回 null）与「出错」（记入 reason/事件）——判据=错误在 gate detail 或事件流可见
