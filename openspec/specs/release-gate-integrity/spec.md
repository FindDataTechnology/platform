# release-gate-integrity Specification

## Purpose

发布前闸必须判**被发布的字节**。任何以上游 commit 范围为依据的闸，其被判内容取自该范围本身，
而不是可能被其他会话改写的工作树；逃生口必须显式、自报，且未识别的配置一律走严格路径。
每个这样的闸还要有以真实历史为夹具的红证，以及一条负对照——缺红证则「永远绿」也能满足，
缺负对照则「永远红」也能满足。

起因是 2026-11-20 同一天两次同类事故：装配塌方三天无人发现，以及推送前 lint 闸读工作树而
静默放行一个启动即崩的 `server.js`。

## Requirements

### Requirement: 发布前闸判被发布的字节

任何以「上游 commit 范围」为依据的发布前闸（推送钩子、CI 的变更集作业）SHALL 从该范围本身
取被判内容，而不是从工作树取。工作树 SHALL NOT 被默认为该范围的内容。

`--files` 形式的调用（CI 在已检出被推 sha 的树上执行）MAY 直接判工作树——那里工作树即该范围。

逃生口 SHALL 是显式且自报的：允许一个具名环境变量把闸切到工作树，但它 MUST 执行时打印一行
说明；任何未识别的取值 MUST 走严格路径（判范围）。闸不得因为读不懂配置而静默放宽自己。

#### Scenario: 工作树被另一个会话改过时仍判范围

- WHEN 推送范围为 `A..B`，且工作树上的同名文件已被改写为无违规内容
- THEN 闸 MUST 判 `B` 里的字节；若 `B` 有违规，闸 MUST 以非零退出码失败
- AND 失败输出 MUST 指名违规规则

#### Scenario: 用户显式要求判工作树

- WHEN 调用方设置把闸切到工作树的环境变量
- THEN 闸判工作树，并在输出里声明这一点，使读日志的人知道判的不是推送内容

#### Scenario: 未识别的开关不放宽闸

- WHEN 该环境变量取一个未被识别的值
- THEN 闸 MUST 走严格路径，不得静默跳过或放宽

### Requirement: 闸的行为有红证与负对照

每个架在依赖边界上的闸 SHALL 有一条**红证**——以真实历史中确实违规的对象为夹具，证明闸会红
并指名原因——以及一条**负对照**——同一个闸对合法对象保持绿。

只有红证时，「永远红」也能满足；只有负对照时，「永远绿」也能满足。两条 MUST 同时存在。

红证所依赖的历史对象被重写而消失时，该测试 MUST 以 skip 并打印原因，MUST NOT 静默变绿。

#### Scenario: 历史夹具消失时如实跳过

- WHEN 红证依赖的提交已不在本仓历史中
- THEN 测试跳过并打印该提交号与「需重新锚定」，CI 不把它算作通过证据

#### Scenario: 负对照挡住「永远红」

- WHEN 一个合法（无违规）的范围被喂给闸
- THEN 闸 MUST 退出 0；若它失败，说明闸的判据本身坏了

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
