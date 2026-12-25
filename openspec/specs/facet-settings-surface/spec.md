# facet-settings-surface Specification

## Purpose
TBD - created by archiving change facet-settings-surface. Update Purpose after archive.

## Requirements

### Requirement: Facet web carries a settings surface

The facet web shell SHALL serve a settings view at `#/settings` inside its normal shell, with panes addressable: `#/settings/pairing|provider|prefs`.

The view SHALL group exactly three panes in order: 设备配对, 模型提供方, 执行偏好. The account control SHALL offer the entry. An anonymous viewer SHALL see login guidance for identity-gated panes, never a signed-in flash.

All copy SHALL come from the five-locale files; `scripts/check-locales.js` parity SHALL remain a hard gate.

#### Scenario: settings opens inside the shell

- **WHEN** a signed-in user selects 设置 from the account control
- **THEN** the settings view SHALL render inside the normal shell with the three panes in canonical order
- **AND** deep links `#/settings/pairing`, `#/settings/provider`, `#/settings/prefs` SHALL open the corresponding pane

#### Scenario: anonymous viewer is told the truth

- **WHEN** an anonymous viewer opens `#/settings`
- **THEN** identity-gated panes SHALL render a login guidance state
- **AND** no pane SHALL claim configured/connected status before identity is known

### Requirement: Pairing pane is the primary code face

The pairing pane SHALL present the device bind-code flow — single-use 5-minute code, QR rendering, countdown, refresh, three data states — consuming the existing contract (`GET /api/mp/bindcode`, `POST /api/app/pair`). The minting pool, TTL, and single-use semantics SHALL NOT change.

The legacy bare page at `/api/mp/bindcode` SHALL remain reachable (CLI copy face and printed QR links depend on it) and SHALL NOT be deleted.

#### Scenario: code mints and expires with the same semantics

- **WHEN** the pairing pane loads
- **THEN** it SHALL display a freshly minted code with a live countdown
- **AND** on expiry it SHALL render the expired state with a refresh action instead of a frozen old code

#### Scenario: existing QR deep links keep resolving

- **WHEN** a previously printed or scanned QR encodes the bare `/api/mp/bindcode` page
- **THEN** that address SHALL keep serving
- **AND** a bind code viewed there SHALL still redeem via the same pair endpoint

### Requirement: Provider pane manages browser-local BYOK credentials

The provider pane SHALL store a BYOK provider `{baseUrl, apiKey, model}` in browser local storage, sent only with that browser's own hosted-session requests and never persisted or logged server-side.

The pane SHALL state in copy that it is browser-local and NOT synced with the CLI's separate `~/.facet/provider.json`. It SHALL reject `wgk-` keys, mask the key on read-back, and render "no provider" as an explicit state — never a silent platform fallback.

#### Scenario: credential stays in the browser

- **WHEN** a viewer saves a provider in the pane and inspects subsequent traffic
- **THEN** the credential SHALL appear only in that browser's own session-start request
- **AND** no facet API SHALL store or echo it server-side

#### Scenario: CLI and web stores do not silently diverge or merge

- **WHEN** a viewer has a provider configured via CLI on one machine and opens the facet web elsewhere
- **THEN** the pane SHALL report its own unconfigured state
- **AND** configuring the pane SHALL NOT write any file on the viewer's local disk

#### Scenario: caller keys are refused

- **WHEN** a viewer pastes a `wgk-` key into the provider pane
- **THEN** the pane SHALL refuse with the reason and SHALL NOT store it

### Requirement: Execution preferences pane owns the harness card

The `~/.facet/harness.json` editing (models, concurrency, harness selection — currently served by `GET/POST /api/harness-prefs`) SHALL render on the settings surface as its own pane. The FleetsView card MAY remain only as a deep link and SHALL NOT keep a second editing implementation.

#### Scenario: one editing implementation, two doors

- **WHEN** the preference is edited from the settings pane and then read via `facet harness` on the CLI
- **THEN** the change SHALL be visible (same file, same validation)
- **AND** the FleetsView entry SHALL navigate to the settings pane instead of rendering its own editor
