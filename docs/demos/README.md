# Demo 记录（demo 车道）

「先做个 demo 看」的产物放这里：`docs/demos/<slug>.md` + 可运行原型（分支/临时目录均可，明确标注 **demo，不是生产代码**）。
demo 不立 OpenSpec change、不开 tide 波次、不进 gate/admit。

## 模板

```markdown
# demo: <slug>

- 日期：YYYY-MM-DD
- 要回答的问题：<一句话>
- 时间盒：<≤1 天；实际花了多久>
- 做法：<原型在哪、怎么跑>
- 看到了什么：<真实输出/截图/数据>
- 结论：**go deep**（升 deep 车道：补目标契约 → 蓝图故事 → 战役） / **no-go**（丢弃）
- 若升 deep，还差什么：<benchmark 三件套 / 验收判据 / 未知数>
```