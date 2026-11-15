## MODIFIED Requirements

### Requirement: Curated recipe mapping

The platform SHALL maintain, as versioned static data, one recipe per business role declaring: the first-install pack list, the default expert reference, the welcome-prompt source, and the layout preset key, plus the role's **landing** — the surface a user of that role starts on (per `layout-configuration`'s landing resolution, which owns the precedence against the deployment default). Recipes are platform-curated and invisible to users; roles without a ready recipe SHALL NOT appear in the questionnaire (per `role-system` they remain assignable by admins). v1 ships ready recipes for `legal`, `stock`, `economic`.

A recipe's landing SHALL be expressed in the same shape a layout preset's landing accepts (a nav registry slug path or `/boards/<served line>`), and SHALL be validated as such by the recipe catalog's own test rather than at runtime: a recipe is static authored data, so a malformed landing is a code defect, not a user input. A recipe MAY omit its landing; the role then inherits the deployment default landing and finally `/chat`. Setting a role's landing SHALL NOT require that role to carry a layout preset, and the two SHALL NOT be inferred from one another.

The recipe's welcome-prompt source field is presently authored but never consumed by any surface: the client's per-pack prompt content module has retired to an empty shell, and no caller reads the plan's `prompts` value. This field SHALL be treated as reserved and SHALL NOT be relied upon to change what a user sees; a later change that revives role-driven welcome prompts SHALL own it.

#### Scenario: recipe drives the provisioning plan

- **WHEN** a user with primary role `legal` confirms provisioning
- **THEN** the plan is derived from the `legal` recipe's pack list, default expert, and layout preset key

#### Scenario: each ready recipe declares a landing

- **WHEN** the recipe catalog's own test enumerates every ready role
- **THEN** each recipe's landing, when present, parses as a nav registry slug path or `/boards/<served line>`, and the test fails naming the recipe otherwise

#### Scenario: a role without a recipe landing falls through

- **WHEN** a user's primary role has a ready recipe that declares no landing and the deployment default declares none
- **THEN** the role contributes no landing and the user lands on `/chat`

#### Scenario: the welcome-prompt source changes nothing

- **WHEN** a recipe declares a welcome-prompt source value
- **THEN** no user-visible surface changes as a result, and the value is not treated as a contract by any caller
