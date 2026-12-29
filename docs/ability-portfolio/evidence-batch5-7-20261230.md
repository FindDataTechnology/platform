# Ability Portfolio — Batch 5–7 Evidence (2026-12-30)

## Scope

- Batch 5: dashboard RBAC resource gate, mount filter, per-widget execution gate.
- Batch 6: role template persistence + personal workbench (API/UI) + `#/rbac` role template display.
- Batch 7: ability catalog coverage (59 abilities / 59 bindings) + skill dispositions + inventory gap accounting.

## Local verification

- `node scripts/check-domain-abilities.mjs` → `domain abilities gate: ok`
- `node --test scripts/test-domain-abilities.mjs facet/dashboard-routes.test.mjs facet/pack-dashboard-routes.test.mjs facet/dashboard-rbac.test.mjs facet/capability-registry.test.mjs scripts/test-facet-solution-routes.mjs test/domains-catalog-runtime.test.mjs test/rbac-runtime.test.mjs test/rbac-decision.test.mjs` → 66 pass / 0 fail
- `npm --prefix web run typecheck` → OK
- `npm --prefix facet/web run build` → built (new WorkbenchView + RbacView compiled)
- `node scripts/rbac-host-wire-gen.mjs --check` → OK (facet-host wire inventory regenerated for new routes)

## Inventory (local build from public pack rows)

- abilities: 59 total / 59 bound / 59 bindings
- packs: 48 total (43 with skills, 9 with toolkits, 9 with MCP, 38 with dashboards)
- skills: 249 unique / 262 refs / 206 covered by abilities / 43 uncovered → 29 non_ability + 14 excluded / 0 unresolved gaps
- toolkits: 18 unique / 21 refs / 18 covered / 0 uncovered
- mcp: 16 servers / 166 tools
- dashboards: 40 declarations / 15 unique / 38 packs

## Production verification

- Pending deployment (append live `/api/ability-inventory`, `/api/ability-catalog`, dashboard/workbench screenshots and RBAC checks after rollout).
