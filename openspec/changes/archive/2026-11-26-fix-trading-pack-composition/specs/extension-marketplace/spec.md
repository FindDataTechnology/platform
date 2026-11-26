# Spec Delta

## Purpose

把「目录条目必须可被真正消费」补进目录供给的契约：discoverability 与 consumption 是两件事，
条目不能只满足前者。缺口来自现文把 registry 条目的 URL 一律钉成网关端点，而网关不转发调用方
凭据——对「逐用户用自己的令牌认证」的服务，这个 URL 恒 401。

## MODIFIED Requirements

### Requirement: Market catalog is sourced from static JSON or remote registry

The market catalog SHALL be loaded from the unified supply catalog projection (openspec: supply-catalog) served by the facet catalog API family, configured via `FACET_CATALOG_URL` (plus optional `FACET_CATALOG_TOKEN` for non-anonymous reads). The server SHALL fetch the projection server-side, cache it, and re-fetch on a TTL (`MARKET_REGISTRY_TTL_SECS` semantics preserved, default 300) via background refresh using the same token; when the refreshed content changes, the server SHALL broadcast a `market_changed` event over WebSocket. When the catalog fetch fails, the server SHALL keep serving the last successfully fetched entries and log a warning.

The hand-curated bundled catalog copy SHALL NOT exist: the bundled `market-catalog.json` / `market-catalog-skills.json` SHALL be generated offline snapshots of the unified catalog (as-of stamped), served only when no catalog source is configured. For the catalog species — remote MCP servers and skills — no merge or collision rule SHALL apply: with a source configured, the online projection is the single truth for those species.

The app-shipped stdio starter servers (a URL-fetch server, a time/date server, and a demo/test server) are product assets, not catalog entries: the market SHALL always append them, online or offline. They carry distinct names that never collide with catalog entries, and their presence SHALL NOT be read as a curation layer.

The legacy `MARKET_REGISTRY_URL` / `MARKET_REGISTRY_TOKEN` direct-registry feed SHALL continue to work during a deprecation window while logging a deprecation warning, and SHALL NOT be combined with `FACET_CATALOG_URL` (the latter wins and a warning names the ignored variable). Registry MCP entries SHALL map to a `configTemplate` whose `url` is the **consumption endpoint for that server** and whose `headers` carries the placeholder authorization (`{ Authorization: "Bearer <your_token>" }`) so the existing `requiresConfig` derivation classifies them as needing user config.

The consumption endpoint SHALL be the address a caller can authenticate against with the credential this platform will inject. For a server whose registered gateway path strips the caller's `Authorization` and authenticates only against its own vault credential, the gateway path SHALL NOT be used as the consumption endpoint; the entry SHALL carry the address that server actually authenticates callers on. A gateway path MAY still be recorded as discoverability metadata, but it SHALL NOT be the URL a profile composes.

#### Scenario: remote market catalog

- **WHEN** `FACET_CATALOG_URL` is configured
- **THEN** the market's catalog species SHALL be the unified supply catalog projection, fetched server-side and cached, with no locally merged or overridden catalog entries

#### Scenario: catalog change propagates to clients

- **WHEN** the catalog content changes on a refresh
- **THEN** the server broadcasts `market_changed` and clients refetch

#### Scenario: registry outage keeps last-good entries

- **WHEN** the configured catalog becomes unreachable after a successful fetch
- **THEN** the market SHALL keep serving the last-good entries and log a warning

#### Scenario: bundled market catalog

- **WHEN** 壹座 starts with neither `FACET_CATALOG_URL` nor legacy registry variables configured
- **THEN** the market SHALL serve the generated offline snapshot, identical to what the export pipeline produced, with its as-of stamp visible to the operator
- **AND** no registry fetch, cache, or refresh SHALL occur

#### Scenario: registry entries merge with bundled catalog

- **WHEN** a catalog source is configured
- **THEN** no catalog entry from the offline snapshot is overlaid or collided away — the market's catalog species are exactly the source's projection — while the app-shipped starter floor is appended regardless

#### Scenario: legacy registry variables deprecate loudly

- **WHEN** `MARKET_REGISTRY_URL` plus `MARKET_REGISTRY_TOKEN` are configured without `FACET_CATALOG_URL`
- **THEN** the market SHALL load from the legacy registry feed during the deprecation window and every refresh SHALL log a deprecation warning

#### Scenario: both sources configured

- **WHEN** both `FACET_CATALOG_URL` and `MARKET_REGISTRY_URL` are configured
- **THEN** the unified catalog SHALL be used, the legacy variable SHALL be ignored, and a warning SHALL name the ignored variable

#### Scenario: 逐用户凭据的服务不用网关路径

- **WHEN** 一个目录条目指向的服务按调用者自己的令牌认证，而注册处网关会剥掉调用方的 `Authorization`
- **THEN** 该条目的 `configTemplate.url` 是调用方能认证的地址，而不是网关路径
- **AND THEN** 用一份有效调用者令牌对该 URL 发起 MCP `initialize` 会成功

#### Scenario: 网关路径仍可作为可发现性元数据

- **WHEN** 一个条目同时记录了网关路径与消费端点
- **THEN** profile 合成使用的是消费端点
- **AND THEN** 网关路径不出现在任何合成出来的 server 行里
