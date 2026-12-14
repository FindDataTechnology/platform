# Spec Delta

## ADDED Requirements

### Requirement: Browsing and trading are two views, and each names what it does

The shell SHALL separate **finding a material** from **obtaining it**, and SHALL place them
unambiguously:

- The **catalog** (`#/catalog`) is the browsing view. It lists every species, and a material's card
  SHALL open that material's **read-only detail in place** — its contents, its version history, its
  provenance — without navigating the visitor out of the catalog. The catalog MUST NOT perform a
  write: no subscribe, no install, no deployment.
- The **packs market** (`#/packs`) is the trading view. Subscribe, install, installed-version
  comparison and deployment bindings SHALL live there and nowhere else.

The catalog's read-only detail SHALL name the trading view as the next step, so a visitor who
decides to obtain a material is never left without a path to it.

A material species SHALL NOT be named by two different labels in the two views when the labels imply
different things. Specifically: the catalog's pack column SHALL be labelled `功能集` (the species'
own name, matching the material narrative's card for that species), and `智能体` SHALL be reserved
for the trading view and the serving plane's instances. One word SHALL mean one thing.

#### Scenario: a pack opens in place, read-only

- **WHEN** a visitor opens a pack's card from the catalog
- **THEN** the pack's detail renders within the catalog, showing its contents and version history, and the catalog does not subscribe, install or deploy anything

#### Scenario: the catalog offers the trading path

- **WHEN** a visitor has a pack's detail open in the catalog and wants to obtain it
- **THEN** the detail names the packs market as where subscribing and installing happen

#### Scenario: the catalog never writes

- **WHEN** any catalog view is used
- **THEN** no request that creates, changes or removes a subscription, an install or a deployment is issued from it

#### Scenario: the trading view keeps its whole job

- **WHEN** a visitor opens the packs market
- **THEN** subscribe, install, installed-version comparison and deployment bindings all work there as before

#### Scenario: one word, one thing

- **WHEN** the catalog and the packs market both present the same species
- **THEN** the catalog labels it `功能集` and the market keeps its own `智能体市场` name — neither view calls the other's job by its own word

## MODIFIED Requirements

### Requirement: Navigation names modules by the viewer's task

The shell SHALL name each module by the task the viewer performs there, in the viewer's own locale,
and SHALL NOT present an untranslated term or an internal architecture term as a user-facing label.
Each concept SHALL carry exactly one name across the shell: the tab label, the view's own title, and
every reference from the docs view SHALL agree. The canonical label set is: intro `介绍`, packs
market `智能体市场`, material catalog `素材目录`, docs `使用指南`, creation face `创作台`, creator
console `我的发布`, curation board `内容运营`; the English source names are the same concepts in
English, and the remaining target locales SHALL translate them rather than carry the English word. A
label SHALL NOT be reused for two different concepts (the viewer's published packs and 壹座's
installed agents SHALL NOT share a name).

The `智能体` word SHALL NOT label a browsing list. Browsing lists name their species by the species'
own name (`功能集`, `生态技能`, `MCP 服务`, `AI 分身`, `官方数据锚`); `智能体` names either the
trading view (`智能体市场`) or a running instance, both of which are about obtaining or serving
rather than finding.

#### Scenario: no latin-only or jargon labels in a translated locale

- **WHEN** the shell renders in zh-CN, es, fr, or ja
- **THEN** no entry label is an untranslated English product word and no label is an internal architecture term

#### Scenario: one concept keeps one name

- **WHEN** the docs view refers to the author surface or the creation face
- **THEN** it uses exactly the label the corresponding entry uses

#### Scenario: locales stay in parity

- **WHEN** the five locale bundles are compared for shell labels
- **THEN** every shell label key exists in all five, and no non-English bundle still carries the English source string (a word the target language uses identically is recorded as a cognate, not accepted silently)

#### Scenario: installed agents are not re-named

- **WHEN** the shell presents the viewer's authored packs
- **THEN** the label differs from the name 壹座 uses for the viewer's installed agents

#### Scenario: the catalog label names the set, not one species

- **WHEN** the catalog entry label is rendered in any locale
- **THEN** it names materials as a set rather than naming only MCP servers and skills

#### Scenario: 智能体 labels trading or running, never a browsing list

- **WHEN** a browsing list presents the pack species
- **THEN** it is labelled `功能集`, and `智能体` appears only on the trading view's name or on a running instance
