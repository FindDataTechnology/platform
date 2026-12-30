# Ability Internationalization — Evidence (2026-12-30)

## Scope

- `ability/1` manifest gains an optional top-level `i18n` overlay map keyed by BCP-47 locale; validation rejects Chinese base keys (`zh`, `zh-*`), empty blocks, unknown fields, empty strings, overlong text (`ABILITY_I18N_INVALID`); manifest diff includes `i18n` in metadata changes.
- Static ability catalog (`web/public/domains.json`, `facet/web/public/domains.json`) covers all 64 abilities, 17 domains, 6 lines and 28 packs with `en` / `es` / `fr` / `ja` overlays; `zh-CN` remains the base language.
- `/api/abilities?locale=xx` and `/api/abilities/:id?locale=xx` project localized summary/display fields while preserving base fields and leaving stored records untouched.
- Display surfaces localize by active platform locale: Ability catalog page (versions + legacy cards, with static-catalog fallback for legacy versioned records), Ability portfolio board (domain labels), domain/detail pages, personal workbench and ACP chat ability picker.

## Local verification

- `node scripts/check-domain-abilities.mjs` → `domain abilities gate: ok` (enforces full `en`/`es`/`fr`/`ja` coverage for every ability/domain/line/pack).
- `node --test test/ability-i18n.test.mjs test/domains-catalog-runtime.test.mjs scripts/test-domain-abilities.mjs scripts/test-facet-solution-routes.mjs test/ability-v2-rbac.test.mjs web/src/lib/localizedContent.test.ts` → 21 pass / 0 fail.
- `npm --prefix web run typecheck` and `npm --prefix web run build` → OK; `npm --prefix facet/web run build` → OK.
- Local runtime `/api/health` active on `1eca7a5113` with asset `assets/index-Bhl_0l5p.js`; local `/api/ability-catalog` → `ok:true`, `domains=17 abilities=64 bindings=64 issues=0`; `/domains.json` ability catalog 64/64 carry all four overlay locales.

## Production rollout

- Code: gitee `origin/main` `1eca7a5113` (contains `b1afbe813f` implementation + `1dc0891eb6` static-catalog fallback for versioned abilities).
- Public snapshot: `FindDataTechnology/platform` commit `4951e22`; `facet-image` run `52667316875` completed `success`.
- Image: `ccr.ccs.tencentyun.com/finddata/zhiyantai-facet:facet-4951e22`, CCR digest `sha256:c63fa0bfbefc9a9801ee8f31686c976999d4b9ead30988a5ac855f5c984d9171` (verified via `skopeo inspect` before bump).
- Deploy repo: `d14f65f0` (`all-services/prod/facet.yaml` image bump + `ability-catalog.yaml` / `domains-catalog.yaml` i18n refresh); ArgoCD `all-services-prod` synced to `d14f65f0`, `deploy/facet` rollout succeeded, pod `facet-6bf445449f-kdwkw` 1/1 Running on `facet-4951e22`.

## Production verification

- **Health**: `GET https://facet.finddatatech.cloud/api/health` → `{"ok":true,"service":"facet","webAsset":"assets/index-Bhl_0l5p.js"}`.
- **In-pod ConfigMaps** (`kubectl exec ... -c facet`): `abilityCatalog=64`, `abilityI18n4=64`; `domains=17`, `domainLabelI18n4=17`; `lines=6`, `lineNoteI18n4=6`.
- **Catalog API**: `GET /api/ability-catalog` → `ok:true`, summary `{domains:17, packs:29, packs_ready:29, abilities:64, bindings:64, skills:211, toolkits:18, unassigned_skills:0, unassigned_toolkits:0, issues:0}`; all 64 `abilities` include `i18n` with `en/es/fr/ja`; domains include `domainLabel_i18n` and lines include `note_i18n`.
- **Runtime static catalog**: `GET /domains.json` → `abilityCatalog=64`, 64/64 with all four locales; `domains=17`, 17/17 with `label_i18n`; `lines=6`, 6/6 with `note_i18n`. Samples for `legal-research`: es `Investigación jurídica y verificación de vigencia`, fr `Recherche juridique et vérification de validité`, ja `法務調査と有効性確認`.
- **Manifest registration gate**: `POST /api/abilities/validate` with valid `i18n` (`en`, `ja`) → `200 ok:true errors:[]`; manifest with `i18n.zh-CN` → `400 ok:false error code ABILITY_I18N_INVALID`.
- **Workbench API**: `GET /api/workbench` → `ok:true`, `catalog.abilities=64` (64/64 carry all four overlay locales), `catalog.dashboards=20`, 1 personal workbench; no ability omitted.
- **Legacy versioned records**: production `/api/abilities` has 57 versioned records, all 57 ids exist in the static catalog. `scripts/backfill-ability-i18n.mjs` backfilled the display-only `abilities.i18n` projection column for all 57 records (dry-run first: `updated:57 unmatched:[]`; executed: `updated:57 remainingMissing:0`). Immutable `ability_versions.manifest` rows and digests were not rewritten (`artifact-building` digest stayed `86cb347c9760…`); UI also retains the static-catalog fallback for safety.
- **Production UI screenshots (1440px)**:
  - Ability catalog, Spanish (`es`), 57 versioned abilities localized: https://aka.doubaocdn.com/s/3gEAMUQ1Lv
  - Ability catalog, Japanese (`ja`), 57 versioned abilities localized: https://aka.doubaocdn.com/s/kjVj2dgBU1
  - Ability portfolio board, Japanese (`ja`), localized domain labels (厳粛テキスト / 知験台（法務案件ワークスペース） etc.), 17/17 domains, 64/64 abilities: https://aka.doubaocdn.com/s/Rk9AdQCuaf
  - Personal workbench, Japanese (`ja`), 64 visible abilities / 20 visible dashboards with localized ability names (法務調査と有効性確認 / 契約レビュー / 民事訴訟9ステップワークフロー ...): https://aka.doubaocdn.com/s/wRTjXiqXbz

## Notes / limitations

- Existing immutable versioned rows were created before manifest `i18n` existed; the append-only version manifest/digest remains untouched, while the summary `abilities.i18n` column has been backfilled from the static catalog for all 57 production records. Verified after backfill: `GET /api/abilities?locale=en/es/fr/ja` returns localized `name`/`description` for all 57/57 records; `GET /api/abilities/legal-research?locale=fr` returns `Recherche juridique et vérification de validité`; sample digest `artifact-building` unchanged (`86cb347c97609c54…`); base zh-CN fields remain intact.
- Board/page UI copy itself remains English on some pages; the data entities (ability/domain/line/pack labels and descriptions) are localized across the five platform locales.
- The workbench screenshot console shows a pre-existing unrelated CORS error for `wanxing.finddatatech.cloud` copilot fetch; workbench loaded and rendered normally (hasJa=true).
## Follow-up: open the locale interface (2026-12-30)

- **Decision**: ability `i18n` overlays are no longer restricted to non-Chinese locales. Any lower-case BCP-47 tag is accepted, including `zh`, `zh-CN`, and future locales such as `pt-BR`; base fields remain the default display text.
- **Validation**: removed the `zh`/`zh-*` rejection from both `validateAbilityI18n` (`lib/ability-i18n.js`) and `validateAbilityManifest` (`packages/facet-kernel/src/ability.js`). Malformed tags, empty blocks, empty values, and field-size/name errors still return `ABILITY_I18N_INVALID`.
- **Resolution**: `pickAbilityLocalized` now checks the requested overlay first for every locale, then primary subtag → `en` → legacy `*_en` → base. `zh`/`zh-*` without an explicit overlay still fall back to the base fields (Chinese main track), never to English. Matching is case-insensitive for user-authored tags (`zh-CN` / `pt-BR`), and `normalizeAbilityFieldI18n` canonicalizes keys to lower case.
- **Frontend parity**: `web/src/lib/localizedContent.ts` applies the same case-insensitive lookup and zh-overlay resolution, so user-defined English-base abilities with Chinese overlays display correctly in the UI.
- **Tests**: `node --test test/ability-i18n.test.mjs scripts/test-domain-abilities.mjs test/domains-catalog-runtime.test.mjs scripts/test-facet-solution-routes.mjs test/ability-v2-rbac.test.mjs web/src/lib/localizedContent.test.ts` — 21/21 pass; `npm run typecheck` pass; `node scripts/check-domain-abilities.mjs` pass.
- **Scope note**: Platform UI language selector and static catalog still ship the five existing locales (`zh-CN/en/es/fr/ja`); the data/API interface now accepts any BCP-47 locale, so adding a future platform language only requires adding its UI copy bundle and registering it. Platform catalog gate continues to require the four overlay locales for bundled catalog entries but does not reject additional locales.

### Production rollout (locale interface open)

- **Public snapshot**: `FindDataTechnology/platform` commit `005ef58` (stacked on `9bb9fde`, no force push); `facet-image` run `52678197026` completed `success`.
- **Image**: `ccr.ccs.tencentyun.com/finddata/zhiyantai-facet:facet-005ef58`, CCR manifest digest `sha256:a62fd6316e2c48562269531ee2f5bbd1484a98b509ea66292aeea010c335dd90` (verified after `tcr-sync.sh`; push to CCR rc=0).
- **Deploy repo**: `fd-infra-deploy` commit `0381e9e8` (`all-services/prod/facet.yaml` image bump) pushed to gitee and github; ArgoCD `all-services-prod` synced `0381e9e8`; Deployment `fd-prod/facet` image `facet-005ef58`, pod `facet-8557bf4b5b-rnvtl` 1/1 Running, health `{"ok":true,"service":"facet","webAsset":"assets/index-B0xSX2vl.js"}`.
- **Manifest gate live**: `POST /api/abilities/validate` with base English + `i18n.zh-CN` + `i18n.zh` + `i18n.pt-BR` → HTTP 200 `{"ok":true,"errors":[]}`; empty `i18n.zh-CN` block → HTTP 400 `ABILITY_I18N_INVALID`.
- **Read API live**: `GET /api/abilities/legal-research?locale=fr` → French name/description; `?locale=zh-CN` and `?locale=zh` → Chinese base; `?locale=pt-BR` (not in shipped catalog) → HTTP 200 with English fallback, confirming arbitrary BCP-47 query locales are accepted without code change.
- **Argo note**: application shows `OutOfSync` only for unrelated `Deployment/fd-open-data-crawl-runner`; all facet resources are Synced and Healthy.
