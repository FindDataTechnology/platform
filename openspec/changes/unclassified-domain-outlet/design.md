# Design

## Context

`pack-domain-taxonomy` 第 3 条要求未归类条目有显式出口。实现现状：

| 要求 | 现状 |
|---|---|
| 词表受控单一真源 | 有（`domainVocabulary`） |
| 条目按领域多值声明 1-3 个 | 有（`sanitizeDomains` + `isDomainSlug`） |
| 按领域筛选 + 分面计数 | 有（`?domain=` + `count > 0` 过滤） |
| **未归类档显式出口** | **无** |

生产实测：164 个在架 pack 里 21 个（13%）`domains` 为空；分面只渲染 `count > 0` 的词表项，所以这 21 个在任何 chip 下都不出现。`?domain=` 走 `json_each(p.domains)`，空数组匹配不上，也无法专门筛出。

## Decisions

### 1. 保留 slug 刻意不在词表里

`__unclassified__` 不是词表项。词表的语义是「可声明的领域」；未归类表示「没有声明」。把它放进词表会让作者能声明它，把一个**状态**降格成一个**可选值**——然后 `domains: ["__unclassified__"]` 就会变成一个合法但无意义的声明。

### 2. 计数与词表项同源

未归类计数来自同一条 `GROUP BY p.category, p.domains` 的结果集（`storedDomains(r).length === 0` 的行求和），不是第二次查询。两条查询会漂移，而这是本仓反复写过规格的那类缺陷。

### 3. 空数组与 NULL 同义

`sanitizeDomains` 在空集时写 `NULL`，但历史行可能是 `'[]'`。筛选分支三者都认（`IS NULL OR = '' OR = '[]'`）。把它们分开会让一批老行永远不会出现在未归类档。

### 4. 与正向筛选互斥而不是取并集

`domain === UNCLASSIFIED_SLUG` 走独立分支，不再进入 `json_each` 那条。一个包不可能既声明了某领域又「未归类」，所以两者取并集没有语义。

## Risks

- 前端若把 `unclassified` 当成普通词表项渲染，会给它显示 slug。**需要前端按 slug 走本地化标签**；本 change 只做后端，前端呈现另开。
- 21 个未归类包里有一部分是 `fleet` 类模板，运营可能选择不补——那未归类档会长期非空。可接受：它显示的是事实。

## Open Questions

- 策展面的「待办高亮」样式属于前端工作，是否要与后端同批交付？当前判断：后端先出（数据要能被读到），前端另开。
