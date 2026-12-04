## ADDED Requirements

### Requirement: 空集、跳过与窄判据不得判绿

任何以「比较 / 集合一致性」为判据的闸 SHALL 区分「比较过且一致」与「没有比较 / 只比较了子集」。
当被比较的集合为空、关键契约检查未能执行、或判据域被声明为比其名声窄时，闸 MUST 以非零退出码
失败，并在输出里说明缺了什么。

降级 MUST 是显式且自报的：只有具名开关（如 `--allow-skip`）可以把缺失检查降级为警告，且降级时
输出 MUST NOT 使用「agree / pass」这类通过措辞。

闸内枚举的判据域（守卫字段清单、禁止路径清单、声明语言集合、红证探测点）SHALL 覆盖其名称所
承诺的对象；每新增一项 MUST 有一条负例证明该条目真的会触发判红。

#### Scenario: 关键契约检查缺失时失败

- WHEN 三方词表闸的 fd-memory 编译产物不可导入
- THEN 闸 MUST 以非零退出码失败，并指名缺失的检查
- AND 闸 MUST NOT 打印「three implementations agree」
- AND 只有显式 `--allow-skip` 时才降级为警告，降级输出 MUST 声明本次不是完整通过

#### Scenario: 零比较不是一致

- WHEN rebuild parity 的 cell 没有任何一个 session 同时存在于 transcript 与 live index
- THEN 闸 MUST 以非零退出码失败并给出 scope / missing 计数，MUST NOT 打印 `PARITY OK 0/0`

#### Scenario: 声明集合缺失即红

- WHEN 声明的 locale 目录之一被删除，或某个 locale 的 bundle 键数为 0
- THEN locale 闸 MUST 以非零退出码失败并指名缺失/为空的 locale，即使剩余语言彼此完全一致

#### Scenario: 禁止路径清单覆盖构建产物

- WHEN 任一 `FORBIDDEN` 路径（`graphify-out/`、`web/dist/`、`facet/web/dist/`、`miniapp/dist/`、
  `dist-opensource/`）出现在 git index 中
- THEN tracked-artifacts 闸 MUST 以非零退出码失败并指名该路径
- AND 红证 MUST 对每个条目各探一次，证明清单里没有永不触发的规则

#### Scenario: facets 数组字段清单完整

- WHEN 代码读取 `facets.categories` / `facets.tags` / `facets.vocabulary` 而未做 `?? []` 兜底
- THEN facets 守卫闸 MUST 判红，与 `facets.lines` / `facets.domains` 同一判据
