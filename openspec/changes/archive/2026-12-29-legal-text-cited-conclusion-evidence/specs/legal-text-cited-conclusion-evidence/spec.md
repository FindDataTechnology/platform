# legal-text-cited-conclusion-evidence Specification

## Purpose

为 `us-lt-cited-conclusion`（结论带出处，引用可回链）故事提供契约：法律文本检索返回的每条结论 SHALL 携带可回链到语料原文的引用（文档 + 1-based 段落号 + 稳定 anchor + 原文 quote + 段落/文档/解析回链 URL），展开引用必须回到真实存在的文档段落、不接受语料中不存在或越界的伪造位置；来源缺失或不可读时保留结论与引用并显式标注「出处不可达」，不静默丢条；场景判据以直接调用真实实现的可复跑探针 `scripts/test-legal-text-stories.mjs`（A1/A2）与 change `acceptance.yaml`、蓝图 `links.changes` 双侧登记为证据。

## ADDED Requirements

### Requirement: 每条法律文本结论附到语料原文位置的可回链引用
法律文本检索返回的每条结论 SHALL 携带引用 `citations[]`（并同步到 `conclusion.citations[]`），每条引用 MUST 带 `stable_id`、1-based `paragraph`、稳定 `anchor`（`<stable_id>#pN`）、取自语料该段原文的 `quote` 与可访问的段落/文档/解析回链 URL；展开结论引用 MUST 重新回链到语料原文，不得接受语料中不存在或越界的段落位置。

#### Scenario: 一次检索返回若干结论，展开任一结论的引用回到真实文档段落
- **WHEN** 运行 `node scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A1`
- **THEN** 输出 `pass us-lt-cited-conclusion.A1: …` 并退出 0；`GET /api/legal-text/search?q=合同&preset=effective-only` 返回 3 条结论，每条结论的引用经 `resolveCitation`、段落回链 URL（`/api/legal-text/documents/:stableId/paragraphs/:n`）、文档回链锚点（`/api/legal-text/documents/:stableId#pN`）、解析 URL 与 `POST /api/legal-text/citations/expand` 展开均 `reachable=true` 且标「出处可达」，quote 与内置语料真实段落一致、锚点真实存在；越界段落（9999）的伪造引用判「出处不可达」

### Requirement: 语料来源缺失或不可读时不静默去掉引用并显式标注「出处不可达」
当某条结论的语料来源缺失或不可读（`source`/provenance 缺失、`source_path`/`source_file` 不可读或校验失败）时，系统 SHALL 保留该结论与它的引用，并 MUST 在命中、展开、解析与回链响应中显式标注「出处不可达」，同时保留原引文与段落位置。

#### Scenario: 来源缺失或不可读仍返回结论与引用并标注「出处不可达」
- **WHEN** 运行 `node scripts/test-legal-text-stories.mjs --story us-lt-cited-conclusion --scenario A2`
- **THEN** 输出 `pass us-lt-cited-conclusion.A2: …` 并退出 0；来源缺失（无 `source`）与来源不可读（`source_path` 指向不存在文件）两条结论都保留（`total=2`）、引用条数不变，`source_status.reachable=false` 且 `source_status.label` / 顶层 `label` / `warnings` / `conclusion` 均明示「出处不可达」；`citations/expand`、`citations/resolve` 与段落回链落点均返回 `reachable=false` 并明示「出处不可达」，原引文 quote 不丢

### Requirement: 故事场景判据以真实实现的可复跑探针为证据
`scripts/test-legal-text-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/legal-text-caliber.js`、`lib/legal-text-citations.js`、`server/routes/legal-text.js`）执行场景判据；任一断言不成立 MUST 具名 fail 非零退出。change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 A1/A2，且与蓝图 `links.changes` 双侧登记。

#### Scenario: 两条场景判据可复跑且声明校验通过
- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs legal-text-cited-conclusion-evidence` 与两条探针命令
- **THEN** 声明校验输出 `legal-text-cited-conclusion-evidence: 2 scenario declaration(s) valid`，两条探针均输出 `pass us-lt-cited-conclusion.A1` / `pass us-lt-cited-conclusion.A2` 并退出 0