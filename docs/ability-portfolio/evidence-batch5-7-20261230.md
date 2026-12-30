# Ability Portfolio — Batch 5–7 Evidence (2026-12-30)

## Scope

- Batch 5: dashboard RBAC resource gate, mount filter, per-widget execution gate.
- Batch 6: role template persistence + personal workbench (API/UI) + `#/rbac` role template display.
- Batch 7: ability catalog coverage (64 abilities / 64 bindings) + skill dispositions + inventory gap accounting.

## Local verification

- `node scripts/check-domain-abilities.mjs` → `domain abilities gate: ok`
- `node --test scripts/test-domain-abilities.mjs facet/dashboard-routes.test.mjs facet/pack-dashboard-routes.test.mjs facet/dashboard-rbac.test.mjs facet/capability-registry.test.mjs scripts/test-facet-solution-routes.mjs test/domains-catalog-runtime.test.mjs test/rbac-runtime.test.mjs test/rbac-decision.test.mjs` → 66 pass / 0 fail
- `npm --prefix web run typecheck` → OK
- `npm --prefix facet/web run build` → built (new WorkbenchView + RbacView compiled)
- `node scripts/rbac-host-wire-gen.mjs --check` → OK (facet-host wire inventory regenerated for new routes)

## Inventory (local build from public pack rows)

- abilities: 64 total / 64 bound / 64 bindings
- packs: 48 total (43 with skills, 9 with toolkits, 9 with MCP, 38 with dashboards)
- skills: 249 unique / 262 refs / 211 covered by abilities / 38 uncovered → 24 non_ability + 14 excluded / 0 unresolved gaps
- toolkits: 18 unique / 21 refs / 18 covered / 0 uncovered
- mcp: 16 servers / 166 tools
- dashboards: 40 declarations / 15 unique / 38 packs

## Production verification

- **Deployment**: `deploy/facet` image `ccr.ccs.tencentyun.com/finddata/zhiyantai-facet:facet-4f6cfc5` ready 1/1 (digest `sha256:9f8d179c04d7800efc2291ffe9179bb1d240ede3a959c8bcc9b086f5c4ca164b`, snapshot `4f6cfc5` / paas gitee main `3e849f740c`); ArgoCD `all-services-prod` GitOps rev `c96a58a6` (deploy roll after `facet-6d342ff` catalog rollout `5ba4ad85`); `/api/health` → `{"ok":true,"service":"facet","webAsset":"assets/index-CywcaGOR.js"}`.
- **Ability catalog**: `/api/ability-catalog` → `ok:true`, `issues:0`, summary `domains=17 packs=29 packs_ready=29 abilities=64 bindings=64 skills=211 toolkits=18 unassigned_skills=0 unassigned_toolkits=0 refs={packs:30,abilities:64,skills:236,toolkits:28}`. `/domains.json` runtime merge picks up 64 `abilityCatalog`, 16 `capabilities` and 17 domains from the `ability-catalog` companion ConfigMap while `domains-catalog` stays below 256KiB (250,364 bytes).
- **Ability inventory**: `/api/ability-inventory` → abilities `total=64 bound=64 unbound=0 bindings=64`; skills `unique=249 refs=262 covered_by_abilities=211 uncovered=38 classified_non_ability=24 excluded_from_ability_scope=14 unresolved_gaps=0 unclassified=0`; toolkits `18/18 covered`, gaps 0.
- **Why 33 catalog issues were fixed**: the first rollout (`facet-53e4660`) attached cross-pack skills to 4 abilities; `buildSolutionAbilities` requires every skill/toolkit to exist in the ability's declared pack. Fix: restored pack-local refs on the 4 abilities, added 5 pack-backed abilities (`investment-committee-workflow`, `content-studio-artifacts`, `video-content-team`, `content-production-team`, `website-content-team`) with their owning packs bound to the domains, and kept `catalog issues=0`; final catalog is 64 abilities / 64 bindings, 211 skills covered.
- **RBAC API**: `GET /api/rbac/role-templates` → 4 default templates (`viewer`, `reviewer`, `approver`, `admin`); `POST /api/rbac/role-templates` + `DELETE` round-trip OK (`qa-role-temp`); `POST /api/rbac/role-assignments` → id 1 assigned `qa-temp@local` to `viewer`, `GET` shows it, `DELETE` revokes; `GET /api/rbac/role-assignments` then 0 active.
- **Dashboard RBAC gate**: `GET /api/dashboards` with owner identity → 20 dashboards, `rbac:{filtered:true,omitted:0}`; `POST /api/dashboards/authorize` for `builtin:observability` + widgets `["legal-research","corporate-investment-advice"]` → 200 `allowed:true`, both widgets allowed, `deniedWidgets:[]`; empty widgets → 200 entrance-only; unauthenticated request → 401 `RBAC_IDENTITY_REQUIRED`.
- **Personal workbench API**: `GET /api/workbench` → ok true with `catalog.abilities=64`, `catalog.dashboards=20`, `workbenches=0`; `PUT /api/workbench/qa-batch7` → version 1 saved; `GET /api/workbench/qa-batch7/versions` → count 1; `POST .../restore` version 1 → ok (new version 2); `POST .../publish` templateId `qa-batch7-template` → ok template v1; `GET /api/workbench` → 1 workbench, 1 template.
- **Production UI screenshots (1440px unless noted)**:
  - Ability board (64/64 Live abilities catalog/declared; Global capability inventory 64 global abilities / 64 bindings / 249 unique skills / 211 covered): https://aka.doubaocdn.com/s/knoah3AMxS
  - Personal workbench (64 visible abilities, 20 visible dashboards, 0 hidden; personal composition editor): https://aka.doubaocdn.com/s/8CNK4fvPIQ
  - RBAC page (4 role templates + explicit role assignments section): https://aka.doubaocdn.com/s/Ew3rHGCmpw
  - Mobile 390px Ability board: https://aka.doubaocdn.com/s/lOYeUVpl1K
- **Known transient note**: during the first request after pod start RBAC PG pool returned `Connection terminated due to connection timeout`; subsequent requests and all verification above returned 200. `Cloud` status pill shows `Unreachable` because the cross-origin wanxing copilot fetch is blocked from facet origin (pre-existing unrelated console error).
