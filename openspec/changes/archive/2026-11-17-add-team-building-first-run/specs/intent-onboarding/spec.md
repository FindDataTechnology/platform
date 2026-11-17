## ADDED Requirements

### Requirement: 问卷接受「我要一支团队」这条非角色路径

问卷 SHALL 在业务角色卡之外提供一条独立的「我要一支团队」入口。它是**意图**而非业务角色：
选择它 MUST NOT 写入任何业务角色指派（`roles` 保持原值），MUST NOT 改变布局层，也 MUST NOT
被记录为 skipped。记录后问卷 SHALL 把用户交给建队门卡的分叉（per `team-building-first-run`），
本能力 MUST NOT 自己实现建队写路径。

#### Scenario: 选团队不写角色

- **WHEN** 未答用户选择「我要一支团队」并确认
- **THEN** 意图档案记录「建队意图」且 `roles` 仍为空
- **AND** 用户的布局层与角色指派保持未指派状态（`standard` 回落不变）
- **AND** 问卷不再出现，建队门卡的三选一承接后续

#### Scenario: 角色路径与团队路径互不覆盖

- **WHEN** 用户先选业务角色 `legal`、之后重新打开问卷改选「我要一支团队」
- **THEN** 业务角色与布局按既有语义保持不变（add-only：不清空已指派角色）
- **AND** 既有的 `legal` 食谱装出的包不被卸载

## MODIFIED Requirements

### Requirement: Curated recipe mapping

The platform SHALL maintain, as versioned static data, one recipe per business role declaring: the first-install pack list, the default expert reference, the welcome-prompt source, and the layout preset key, plus the role's **landing** — the surface a user of that role starts on (per `layout-configuration`'s landing resolution, which owns the precedence against the deployment default). Recipes are platform-curated and invisible to users; roles without a ready recipe SHALL NOT appear in the questionnaire (per `role-system` they remain assignable by admins). v1 ships ready recipes for `legal`, `stock`, `economic`.

A recipe's pack references SHALL resolve against the deployment's market by the pack's authored display name. Because the marketplace display names change while recipes are static data, reference resolution SHALL tolerate a rename instead of silently failing: a reference that does not match any listing's display name exactly SHALL be retried against the listing's name with whitespace and the `·` separator normalized, and the resolution result SHALL name the listing it matched. A reference that still resolves to nothing SHALL be reported as unavailable (never as an empty success), and the recipe catalog's own test SHALL enumerate every ready role's references and fail naming any reference that matches no listing in the reference market snapshot.

A recipe's default expert SHALL name an expert this deployment can actually select: either a catalog agent in the deployment's merged catalog, or the built-in local agent. When the named expert is not present in the current deployment, provisioning SHALL select the built-in local agent instead and SHALL report the substitution with the missing expert's id — MUST NOT report "selected" for an expert that was never selected. The recipe catalog's own test SHALL assert that each ready recipe's expert reference resolves on at least one deployment shape (cloud catalog or bundled local), and SHALL fail naming the recipe otherwise.

A recipe's landing SHALL be expressed in the same shape a layout preset's landing accepts (a nav registry slug path or `/boards/<served line>`), and SHALL be validated as such by the recipe catalog's own test rather than at runtime: a recipe is static authored data, so a malformed landing is a code defect, not a user input. A recipe MAY omit its landing; the role then inherits the deployment default landing and finally `/chat`. Setting a role's landing SHALL NOT require that role to carry a layout preset, and the two SHALL NOT be inferred from one another.

The recipe's welcome-prompt source field is presently authored but never consumed by any surface: the client's per-pack prompt content module has retired to an empty shell, and no caller reads the plan's `prompts` value. This field SHALL be treated as reserved and SHALL NOT be relied upon to change what a user sees; a later change that revives role-driven welcome prompts SHALL own it.

#### Scenario: recipe drives the provisioning plan

- **WHEN** a user with primary role `legal` confirms provisioning
- **THEN** the plan is derived from the `legal` recipe's pack list, default expert, and layout preset key

#### Scenario: a renamed pack reference still resolves

- **WHEN** a recipe references a display name whose listing has been renamed (whitespace or `·` differs)
- **THEN** the plan shows that listing as installable (or already installed) rather than unavailable
- **AND** the plan names the listing it matched

#### Scenario: an unresolvable reference is reported, not swallowed

- **WHEN** a recipe reference matches no listing in the deployment's market
- **THEN** the plan marks it unavailable and the confirmation list's closing note says some content is currently unavailable
- **AND** the recipe catalog test fails naming that reference against the reference snapshot

#### Scenario: missing expert substitutes honestly

- **WHEN** the deployment's merged catalog does not contain the recipe's named expert
- **THEN** provisioning selects the built-in local agent and its result carries the missing expert's id and the substitution
- **AND** MUST NOT report the named expert as selected

#### Scenario: each ready recipe declares a landing

- **WHEN** the recipe catalog's own test enumerates every ready role
- **THEN** each recipe's landing, when present, parses as a nav registry slug path or `/boards/<served line>`, and the test fails naming the recipe otherwise

#### Scenario: a role without a recipe landing falls through

- **WHEN** a user's primary role has a ready recipe that declares no landing and the deployment default declares none
- **THEN** the role contributes no landing and the user lands on `/chat`

#### Scenario: the welcome-prompt source changes nothing

- **WHEN** a recipe declares a welcome-prompt source value
- **THEN** no user-visible surface changes as a result, and the value is not treated as a contract by any caller

### Requirement: Provisioning is add-only and idempotent

Activation SHALL subscribe the recipe's packs via the existing installation path (admission-checked), set the recipe's default expert as the user's initial selected expert, and rely on the assigned roles for layout (per `layout-configuration`). Activation SHALL NEVER uninstall or modify resources the user already has, and SHALL be idempotent: re-activation with unchanged answers installs nothing twice. Self-service onboarding SHALL NEVER grant the admin flag.

Activation's expert step SHALL report one of three outcomes and MUST NOT collapse them: `selected` (the named expert was selected), `substituted` (a different expert was selected, carrying the requested id and the selected id), `failed` (carrying the reason). An installation item's outcome SHALL likewise distinguish `installed`, `already-installed`, `unavailable`, and `failed`; an item that was not installed MUST NOT be reported as installed.

#### Scenario: existing packs untouched

- **WHEN** the user already installed one of the recipe's packs manually before activating
- **THEN** activation skips it and the user's other installed resources are unchanged

#### Scenario: re-activation is idempotent

- **WHEN** the user re-opens the questionnaire, re-submits the same roles, and activates again
- **THEN** no duplicate subscription or duplicate expert change occurs beyond re-asserting the same state

#### Scenario: default expert follows the primary role

- **WHEN** activation completes for primary role `legal`
- **THEN** the chat's initially selected expert is the `legal` recipe's default expert, and the welcome prompt cards follow it (per `chat-welcome-state`)

#### Scenario: expert step reports substitution, not success

- **WHEN** activation runs on a deployment whose catalog lacks the recipe's expert
- **THEN** the expert result reports `substituted` with the requested and selected ids
- **AND** the confirmation list states which expert was actually selected
