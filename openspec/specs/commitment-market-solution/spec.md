# commitment-market-solution Specification

## Purpose
定义求职/招聘方案（承诺市场）在 FACET 方案频道的对外行为：双边角色与套装绑定、三态裁决与陈旧、雇主核验三态、首试只读、工具链闭合与边界声明。

## Requirements

### Requirement: 方案在册与可深链

系统 SHALL 以 id `commitment-market` 在领域目录、方案档案与就绪账本中登记该方案，三处 id 集合相等；`line` 为 `facet`，`visibility` 为 `public`。方案页 MUST 可从 FACET `#/domains/commitment-market` 与 `#/solutions/commitment-market` 打开，MUST NOT 因「板块」跳过任何一处登记。

#### Scenario: 目录有方案但档案缺失

- **WHEN** 目录含 `commitment-market` 而方案档案没有该 id
- **THEN** 校验判为不一致并点名该领域与缺失的档案

#### Scenario: 两个深链打开同一方案

- **WHEN** 分别打开 `#/domains/commitment-market` 与 `#/solutions/commitment-market`
- **THEN** 两个地址呈现同一方案内容，不出现空态或 404

#### Scenario: 以板块为由跳过档案

- **WHEN** 实现把该方案登记为「板块」而不写方案档案或就绪账本
- **THEN** 校验判红并点名缺失的登记处

### Requirement: 双边角色与套装绑定

方案页 SHALL 同时呈现需求方（立契）与供给方（竞契）两侧，并列出该领域全部直接相关的已上架套装；至少含 `承诺市场 · 需求方` 与 `承诺市场 · 供给方` 为 required，三份协议包为 optional。每个绑定 MUST 含 packId、展示名、角色与 `required|optional`，且 MUST 解析到 live market 同 id 同展示名。

#### Scenario: 只列需求方一侧

- **WHEN** 方案页只展示需求方套装而市场同时有供给方套装
- **THEN** 校验判为不一致并点名缺列的供给方套装

#### Scenario: packId 与展示名不匹配

- **WHEN** 某绑定的 packId 对应市场展示名与条目里的展示名不同
- **THEN** 校验判红并点名该绑定

#### Scenario: 协议包被隐藏

- **WHEN** 市场有三份协议包而方案页一个都不列
- **THEN** 校验判红并点名缺失的协议包

### Requirement: 三态裁决与陈旧

方案页 SHALL 以通过、失败、无法判定三态呈现裁决，并把「无法判定」与「通过」在视觉与字段上区分；MUST NOT 用绿色表示无法判定。页面 SHALL 显示最近一次陈旧扫描的结果；裁决在到期、判据升版或上游变更后 MUST 标陈旧，MUST NOT 继续作为现行凭证呈现。

#### Scenario: 无法判定被渲染成绿色

- **WHEN** 某裁决状态为「无法判定」而页面用通过样式或绿色呈现
- **THEN** 视为不符合本要求并判红

#### Scenario: 判据升版后仍显示通过

- **WHEN** 裁决的判据版本已升版且陈旧扫描已标陈旧，页面仍只显示「通过」
- **THEN** 视为不符合本要求并判红

#### Scenario: 陈旧裁决带原因

- **WHEN** 裁决被标陈旧
- **THEN** 页面显示陈旧标记与 `staleReasons`，并给出恢复现行所需的复跑路径

### Requirement: 首试只读与写入边界

方案首试 SHALL 默认只读：读取一条真实种子承诺与其裁决，显示 `source` 与 `as_of`；MUST NOT 在首试中向生产登记账写入承诺或裁决。任何写入演示 MUST 标注「写入演示账本」并声明可清账的演示命名空间；MUST NOT 以删除生产记录作为复位。

#### Scenario: 首试写入生产账本

- **WHEN** 首试动作调用 `create_commitment` 或 `record_verdict` 写生产登记账
- **THEN** 视为不符合本要求并判红

#### Scenario: 写入演示没有清账路径

- **WHEN** 某写入演示只声明「演示后删除记录」而没有独立演示命名空间
- **THEN** 视为不符合本要求并判红

#### Scenario: 样例没有来源与日期

- **WHEN** 首试样例显示承诺或裁决正文但没有 `source` 或 `as_of`
- **THEN** 视为不符合本要求并判红

### Requirement: 雇主核验三态

方案页的雇主核验块 SHALL 按 `employer-attestation` 纪律呈现：主体锚入口、劳动争议三态（命中/零命中/通道不可用）、三条局限、薪资两口径分列。零命中 MUST 写成「检索成功、无命中」，MUST NOT 写成「无争议」；品牌名 MUST NOT 作为入口；MUST NOT 宣称「完整核验」。

#### Scenario: 零命中写成无争议

- **WHEN** 劳动争议检索成功但零命中，页面写「该公司无劳动争议」
- **THEN** 视为不符合本要求并判红

#### Scenario: 品牌名作为核验入口

- **WHEN** 页面允许以「腾讯」这类品牌名发起雇主核验
- **THEN** 请求被拒绝，并提示改用统一社会信用代码或企业法律全称

#### Scenario: 薪资两口径被合并

- **WHEN** 页面把 `urban_unit` 与 `urban_on_post` 合并成一个薪资数
- **THEN** 视为不符合本要求并判红

### Requirement: 工具链闭合与探针覆盖

方案声明的每个 MCP server/tool MUST 在 live registry 在册且为 commercial；缺一个 MUST 使该领域就绪读数降级，方案页 MUST 显示「工具面未通电」而非可安装入口。领域探针 MUST 对每个声明的 server 至少调用一个工具；缺一个 MUST 判失败，MUST NOT 判「判不出」。

#### Scenario: 缺承诺登记服务

- **WHEN** 方案绑定声明 `fd-commitment-registry` 而 live registry 没有该 server
- **THEN** 该领域就绪读数降级，方案页显示工具面未通电

#### Scenario: 只探一个 server

- **WHEN** 方案声明六个 MCP server 而探针只调用其中一个
- **THEN** 该领域判失败并点名未覆盖的五个 server

#### Scenario: registry 不可达

- **WHEN** 探针无法连接 live registry
- **THEN** 判「判不出」，MUST NOT 当作通过

### Requirement: 边界声明

方案页 SHALL 明示：不做岗位列表站、不做简历解析/匹配、不做 ATS 内嵌；平台不代赔、不做无限责任；不保证录用；试作必须范围/付费/同意三件套。MUST NOT 使用「包就业」「保证录用」「平台兜底」等表述。

#### Scenario: 页面宣称包就业

- **WHEN** 方案页出现「包就业」「保证录用」或等价承诺
- **THEN** 视为不符合本要求并判红

#### Scenario: 试作缺付费或同意

- **WHEN** 方案页给出试作入口但没有写明付费形态或知情同意
- **THEN** 视为不符合本要求并判红

### Requirement: 方案特殊性与解法证据

方案档案的 `distinct` 与 `solves` SHALL 遵守 `solution-distinctiveness`：`distinct` 写出「把岗位打包变成可裁承诺」的锋利点且不与其它方案逐字相同；`solves` 恰好三步，每步带可核证据（拒收码、非自证裁决、陈旧扫描 rc=1）。

#### Scenario: 特殊性是模板句

- **WHEN** `distinct` 与另一份方案逐字相同，或只复述 `problem`
- **THEN** 校验判红并点名相关方案

#### Scenario: 某步没有证据

- **WHEN** `solves` 的任一步 `evidence` 为空或只是套话
- **THEN** 校验判红并点名该方案与该步序号
