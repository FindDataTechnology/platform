# facet-bench-resources Specification

## Purpose
FACET 作为知验台（bench）数据的**客户主视图**：把「已发布本体 + 公开标准对齐 + 覆盖率」以清晰、可用、好看的方式呈现，并按每域可见性（公开/需登录/私有，默认公开）裁剪；呈现层守 facet 设计契约。

## Requirements

### Requirement: 目录只呈现已发布本体，并给出主要读数

FACET 资源目录 SHALL 只列出**已发布**（`ontology_publications` 有最新版本）的本体域，每域卡片 SHALL 至少显示：域名称、实体总数、已对齐的标准徽章、覆盖率、`as_of`/版本/新鲜度。
未发布或已下线的域 MUST NOT 出现在目录；缺字段时 SHALL 显示「未取得」而非编造。

#### Scenario: 未发布的域不出现
- **WHEN** 某域有 KU 但无 `ontology_publications` 行
- **THEN** 目录不显示该域（与"未同步"根因一致：发布才可见）

#### Scenario: 覆盖率与新鲜度可见
- **WHEN** 某域已发布且有对齐
- **THEN** 卡片显示覆盖率数字与 `as_of` 时间，陈旧数据显示为陈旧、不伪装新鲜

### Requirement: 详情呈现覆盖率台账与按标准分组的对齐

域详情 SHALL 呈现：覆盖率台账（已对齐 / 有意不对齐 / 待补 分计）、按标准分组的对齐表（标准 + 每类对齐数 + 真实术语标识）、实体类型分布、图谱、实例分页/搜索、导出。
对齐关系 SHALL 取既有 `standard-alignment` 读面（控制台/DB 同源），MUST NOT 另造一份。

#### Scenario: 覆盖率三态分计
- **WHEN** 某域有已对齐、有意不对齐、待补三类
- **THEN** 详情分别计数，不把「有意不对齐」并进「待补」

#### Scenario: 对齐术语可核
- **WHEN** 展开某标准的对齐
- **THEN** 每行给出真实术语标识（IRI/类名），可回溯来源

### Requirement: 可见性按域可配，默认公开

每个域 SHALL 可配可见性 `public` | `login` | `private`，**默认 `public`**（内部成果默认公开）。
- `public`：匿名目录与详情可见（含标准徽章/覆盖率）；
- `login`：匿名目录可见摘要（域/实体数），**明细（对齐表/实例/覆盖率细目）需登录**；
- `private`：匿名目录不出现，仅登录且授权可见。
可见性 SHALL 在上游机器面（匿名 `/api/public/overview`、机器 `/ontology`）与 FACET 呈现两处一致生效，MUST NOT 一处公开一处封锁。

#### Scenario: 默认公开
- **WHEN** 某域未显式配置可见性
- **THEN** 按 `public` 处理

#### Scenario: 私有域匿名不可见
- **WHEN** 某域可见性为 `private`
- **THEN** 匿名 `/api/public/overview` 不列它，FACET 目录也不出现

### Requirement: 呈现层遵守 facet 设计契约并被重设计

资源目录/详情/图谱 SHALL 用 impeccable 重设计，且 MUST 遵守 `facet/web/DESIGN.md`：语义字号阶梯（正文 ≥ 12px）、间距语义阶、微标白名单、每页恰好一个 `h1`、五语（zh/en/ja/es/fr）同字。
MUST NOT 引入第二套视觉体系或任意值偏离契约。

#### Scenario: 一页一个 h1 且五语一致
- **WHEN** 渲染资源目录页
- **THEN** 恰好一个 `h1`，五语标题同字

#### Scenario: 无低于 12px 的正文
- **WHEN** 检查重设计后的资源视图
- **THEN** 无 prose 文本低于 `text-xs`（12px）
