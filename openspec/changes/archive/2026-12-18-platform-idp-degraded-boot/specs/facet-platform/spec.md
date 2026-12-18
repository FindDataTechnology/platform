# facet-platform delta

## ADDED Requirements

### Requirement: identity outage degrades login only

When the IdP discovery is unreachable at boot, the platform SHALL start with an `identity: degraded` health state, serve all non-login routes, answer login routes 503 naming `idp_unreachable`, and recover in-process when discovery returns.

#### Scenario: boot during an IdP outage
- **WHEN** discovery returns 5xx at boot
- **THEN** the server listens, non-login routes answer, login routes 503 with reason idp_unreachable, and health.identity=degraded

#### Scenario: in-process recovery
- **WHEN** a degraded process observes discovery succeed within 60s
- **THEN** health.identity=ok and login routes work without a pod restart
