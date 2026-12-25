# Design

## Decisions

**D1 hash routes, not router.** The facet web shell is a hand-rolled hash view switch (`facet/web/src/App.tsx` `viewFromHash`). Settings joins it as `settings` view with a sub-hash (`#/settings/pairing|provider|prefs`), parsed like `#/studio?doc=` already is. No react-router dependency added.

**D2 pairing pane reuses the existing contract verbatim.** `facet/pairing.js` already serves `GET /api/mp/bindcode` (bare HTML with inline QR + refresh link) and `POST /api/app/pair`. The pane consumes the same endpoints; `pairing.js` changes only its HTML page body to redirect into `/#/settings/pairing` (or the pane advises CLI users with the legacy URL). The 5-minute single-use pool is untouched — that is the interop contract with 壹座's `FacetMarketConnectPanel`.

**D3 BYOK is browser-local by design, and the pane says so.** Server-side storage was rejected: it would create a second provider store with different lifecycle from `~/.facet/provider.json`, and the hosted session endpoint (`facet/session-routes.js`) already defines BYOK as request-scoped, never persisted. The pane therefore persists only in `localStorage` and injects into the session-start request. The same validation rules as the CLI (`packages/…`/`facet/cli/facet.js` `providerRun`): reject `wgk-`, require baseUrl+apiKey on first save, merge partial writes — implemented once in a shared module under `facet/web/src` and reused by the pane; the CLI cannot import web code, so the rule is duplicated as a small pure validator with one test file pinning both call sites to the same fixtures.

**D4 prefs pane moves the card, not the endpoint.** `GET/POST /api/harness-prefs` (facet/board-dispatch.js) stays; `FleetsView.tsx`'s card block (lines ~428-467 fetch calls + the prefs title card) moves into the settings pane; FleetsView renders a link. One implementation, one store (`~/.facet/harness.json`).

**D5 access rules.** Pairing and prefs need identity (they act on the viewer's own account / preferences); provider pane is viewable while anonymous but saving requires a session (the hosted-session request itself needs an identity).

## Risks

- **i18n**: facet web locales already enforce parity; three new panes add ~40 keys × 5 locales. `scripts/check-locales.js` is the gate.
- **DESIGN.md §8 container rule**: settings is a 内容型 surface — use the `split` container (`Rail` + `Measure`).
- **Session-start provider injection**: the hosted session endpoint validates `provider` shape today; the pane must match its field names exactly (`baseUrl/apiKey/model`) or the turn 400s.
