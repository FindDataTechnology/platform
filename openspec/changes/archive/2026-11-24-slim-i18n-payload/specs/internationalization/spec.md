# Spec Delta

## MODIFIED Requirements

### Requirement: i18n runtime initialized with a common namespace and English fallback

The React web shell SHALL initialize `react-i18next` before the application tree renders, configured with a single `common` namespace. The active locale's bundle and the `en` bundle SHALL be present at first render; the other supported locales (`zh-CN`, `es`, `fr`, `ja`, minus the active one) SHALL be loaded on demand. `en` SHALL be the source-of-truth and the `fallbackLng`; any translation key missing from the active locale's bundle SHALL resolve to the `en` value, and SHALL never throw or render an empty/raw key.

#### Scenario: i18n is ready before the app renders

- **WHEN** the web bundle loads
- **THEN** i18next SHALL be initialized with the `common` namespace, the active locale's bundle, and the `en` bundle before the React tree mounts
- **AND** the React tree SHALL mount only after initialization completes

#### Scenario: missing key falls back to English

- **WHEN** the active locale is `ja` and a key exists in `en/common.json` but not in `ja/common.json`
- **THEN** the UI SHALL render the English value for that key
- **AND** SHALL NOT render the raw key string or an empty node

#### Scenario: only the active locale rides the first paint

- **WHEN** the active locale is `zh-CN`
- **THEN** the first-paint JavaScript payload SHALL include the `zh-CN` and `en` bundles only
- **AND** SHALL NOT include the `es`, `fr`, or `ja` bundles

#### Scenario: a non-active locale is loaded on demand and applied

- **WHEN** the user switches the active locale to `fr` and the `fr` bundle has not been loaded yet
- **THEN** the shell SHALL load the `fr` bundle and, on completion, render in French
- **AND** `localStorage["platform.locale"]` SHALL carry `fr` only after the switch succeeds

#### Scenario: a failed locale load does not blank the UI

- **WHEN** loading the target locale's bundle fails
- **THEN** the shell SHALL keep rendering in the previously active locale
- **AND** SHALL surface a retryable error rather than an empty or raw-key UI
