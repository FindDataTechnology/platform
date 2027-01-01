# Open Locale Overlays, Ability i18n Publish UI, Extensible Locale Registry — Evidence (2026-12-30)

## Scope

Batch 9 completes the remaining five internationalization follow-ups on top of `4af7b95478`:

1. **Pack manifest locales opened to any BCP-47 tag**: `lib/pack-locale.js`, `lib/pack-manifest.js` and `packages/facet-market/src/packs.js` no longer reject `zh` / `zh-*` overlays; `normalizeLocale("zh-CN")` keeps the full lower-case BCP-47 tag; locale lookup is case-insensitive with primary-subtag fallback and `zh` overlays now apply as explicit overrides. Duplicate locale keys that differ only by case are rejected at manifest validation.
2. **Ability i18n publish/edit UI**: `web/src/components/domain/AbilityCatalogView.tsx` exposes a creator/admin-only publish panel on `#/abilities`, backed by `validateVersionedAbility` / `publishVersionedAbility` in `web/src/lib/abilities-client.ts`. It supports editing an existing ability manifest or creating a new one, any number of BCP-47 i18n rows, client-side checks for malformed tags / case-insensitive duplicates / missing required fields, server validation errors, and reload of the registry after publish.
3. **Ability i18n data backfill and cleanup**: `scripts/backfill-ability-i18n.mjs` updated 8 legal abilities in local PostgreSQL; the obsolete `local-ops-smoke` test record was removed; 16 real abilities from adjacent product lines were preserved untouched.
4. **Extensible platform UI locale registry**: `web/src/locales/registry.json` is the source of truth for supported locales; `web/src/i18n/config.ts`, `web/src/i18n/index.ts`, `web/src/i18n/useLanguage.ts` derive runtime config and dynamically discover `locales/*/common.json` bundles; `scripts/check-locales.js` validates the registry structure and every discovered bundle. Adding a new UI language now requires registering it in the JSON registry and adding a locale bundle directory, not editing a hard-coded union type.
5. **Case-insensitive duplicate locale guard and end-to-end coverage**: both `validateAbilityI18n` (`lib/ability-i18n.js`) and `validateAbilityManifest` (`packages/facet-kernel/src/ability.js`) reject colliding locale keys such as `zh-CN` and `zh-cn`. HTTP tests cover `POST /api/abilities` with an English base plus `zh` / `zh-CN` overlays and subsequent `GET /api/abilities/:id?locale=zh-CN|zh|pt-BR` resolution, plus `POST /api/abilities/validate` rejection of duplicate locale keys.

## Local verification

- `node --test test/ability-i18n.test.mjs web/src/lib/abilities-client.test.mjs` → **20 pass / 0 fail**.
- `node --test scripts/test-pack-locale.mjs scripts/test-pack-locale-validation.mjs scripts/test-pack-display-format.mjs` → **68 pass / 0 fail**.
- Broader regression suites run before commit: pack locale/routes/mypacks/fleet-template/official-en/official-locale-gate/display-format → 90 pass; cast-manifest / i18n-split / locale-parity / market-locale-refetch / runtime-profile-i18n / ability-v2-rbac → 31 pass.
- `node scripts/check-locales.js` → `all 7 locale bundles OK` (web locale list now read from `web/src/locales/registry.json`).
- `npm --prefix web run build` → success; `node scripts/check-i18n-split.mjs` → `1 locale(s) in the entry chunk (en), 1285 KB raw`.
- **Local UI publish smoke**: temporary local service on port 3166 + Chrome CDP opened `#/abilities` with an admin token, opened the publish panel, published `i18n-ui-smoke-20261230@1.0.0` with a `pt-BR` overlay; UI notice read `已发布 i18n-ui-smoke-20261230@1.0.0 → stable`; `GET /api/abilities/i18n-ui-smoke-20261230?locale=pt-BR` returned the localized name/description. The temporary service was stopped and the smoke row was removed from local PostgreSQL.
- **Local PostgreSQL**: before cleanup, backfill dry-run reported `catalogAbilities=64,totalRows=25,updated=8,unmatched=17`; execution updated the 8 legal abilities. After removing `local-ops-smoke` and the UI smoke record, local `abilities` has 24 rows, 8 with `i18n`; 16 unmatched records from other product lines remain intact. Local `GET /api/abilities?locale=fr` and detail endpoints returned French text for the backfilled legal abilities.

## Production rollout

- **Source**: gitee `origin/main` `4af7b95478` (later `origin/main` includes the unrelated `f74d84855a2c` memory mount commit; this rollout is built from `4af7b95478`).
- **Public snapshot**: `FindDataTechnology/platform` commit `04b4ced` (stacked on `fc439d0`, no force push); `facet-image` run `52688135992` completed `success`.
- **Image**: `ccr.ccs.tencentyun.com/finddata/zhiyantai-facet:facet-04b4ced`; HKCCR main digest `sha256:527345c8c76eaa090008e234250423a7995febe34b3a976fb701014aae13f09a`; CCR manifest digest `sha256:b4327bdf925c6f2df9f02dc104ecba213f1d274db048a16ec0211fa0f3d03dad` (verified via `skopeo inspect` after relay sync).
- **Deploy repo**: commit `d10fc004e4d3e62ca8208be23722fc67b0a92d71` (`all-services/prod/facet.yaml` image bump) pushed to gitee and GitHub; ArgoCD application `all-services-prod` refreshed and synced to `d10fc004`.
- **Cluster**: `fd-prod/facet` Deployment image `facet-04b4ced`; pod `facet-f8bcd78fc-qpghd` 1/1 Running; `kubectl rollout status deploy/facet` succeeded.
- **Health**: `GET https://facet.finddatatech.cloud/api/health` → `{"ok":true,"service":"facet","webAsset":"assets/index-Dc6Pea_n.js"}`.

## Production verification (read-only; no production test records created)

- **Identity**: `GET /api/whoami` with release admin headers → `email=owner@finddata.local`, groups `owners/creators/platform`, `creator=true`, `admin=true`, `accessMode=open`, `loginEnabled=true`.
- **Ability manifest gate accepts arbitrary locales**:
  - `POST /api/abilities/validate` with an English-base ability carrying `i18n.pt-BR` and `i18n.zh-CN` → HTTP `200`, `{"ok":true,"schema":"ability/1","errors":[]}`.
  - `POST /api/abilities/validate` with both `i18n.zh-CN` and `i18n.zh-cn` → HTTP `400`, `ok:false`, `code: ABILITY_I18N_INVALID`, error `duplicate locale 'zh-cn' collides case-insensitively with 'zh-CN'`.
- **Pack manifest gate accepts `zh-CN` overlays**:
  - `POST /api/packs/validate` with a base manifest plus `i18n.zh-CN` name/description/guide overlay → HTTP `200`, `{"valid":true,"errors":[],"caller":{"publishEligible":true}}`.
  - `POST /api/packs/validate` with `i18n.zh-CN` and `i18n.zh-cn` → HTTP `200`, `{"valid":false,...}` with case-insensitive duplicate locale error `i18n locale 'zh-cn' duplicates 'zh-CN' (case-insensitive)`.
- **Production Ability catalog UI (`https://facet.finddatatech.cloud/#/abilities`, 1440px, zh-CN)**:
  - Registry shows **57 个版本化能力**.
  - Admin sees the **“发布 / 编辑多语言 Ability”** toggle; opening it renders the publish/edit panel with ability selector, ID/version/channel/base name/description/skill fields and **“+ 添加语言”** action.
  - Adding an i18n row renders locale placeholder **`zh-CN / pt-BR`** and localized name/description fields (confirmed arbitrary BCP-47 input affordance).
  - Screenshot: https://aka.doubaocdn.com/s/XyakVqzgQN

## Notes / limitations

- Production DB was intentionally not mutated by verification: Ability publish itself was exercised end-to-end against a temporary local service with real CDP UI submission and API readback, then cleaned; production verification covers the live manifest validation gate, the live packed locale gate and the live read-only UI panel.
- The 8 backfilled local legal abilities and the 16 preserved non-catalog abilities are local-only data and do not affect production.
- The public snapshot excludes two pre-existing documentation files that contain internal-only markers (same exclusions as the prior rollout); the evidence document lives on the internal main repository.
- **Follow-up**: both pre-existing docs were then sanitized in main (`evidence-batch8` private deploy-repo name; `cross-machine-evidence` tailnet IPs replaced with machine labels), so future public snapshots no longer require temporary exclusions for these files.