# Spec Delta

## MODIFIED Requirements

### Requirement: Browsing and trading are two views, and each names what it does

The shell SHALL separate **finding a material** from **obtaining it**, and SHALL place them
unambiguously:

- The **catalog** (`#/catalog`) is the browsing view. It lists every species. Opening a material
  from the catalog SHALL take the viewer to that material's **detail address** within the same
  shell, and the catalog's own state (species tab, search term, page) SHALL survive the round trip
  so the viewer returns where they left. The catalog MUST NOT perform a write: no subscribe, no
  install, no deployment.
- The **packs market** (`#/packs`) is the trading view. Subscribe, install, installed-version
  comparison and deployment bindings SHALL live there and nowhere else.

A pack's detail SHALL be a **single address** shared by both views (`#/packs/<id>`), carrying no
origin parameter. Whether that address offers trading actions SHALL follow **the viewer's session**,
not the view it was reached from: a signed-in viewer gets subscribe and install; a visitor without a
session reads the same detail and is told that signing in enables them. Read-only is therefore a
property of being anonymous, not a property of arriving from the catalog.

A material species SHALL NOT be named by two different labels in the two views when the labels imply
different things. Specifically: the catalog's pack column SHALL be labelled `功能集` (the species'
own name, matching the material narrative's card for that species), and `智能体` SHALL be reserved
for the trading view and the serving plane's instances. One word SHALL mean one thing.

#### Scenario: a pack opens in place, read-only

- **WHEN** an anonymous visitor opens a pack's card from the catalog
- **THEN** the pack's detail renders at its own address within the shell, showing its contents and version history read-only, and no subscribe, install or deploy request is issued

#### Scenario: the catalog offers the trading path

- **WHEN** an anonymous visitor is reading a pack's detail reached from the catalog and wants to obtain it
- **THEN** the detail says that signing in enables subscribing and installing, and names the packs market as where those happen

#### Scenario: the catalog never writes

- **WHEN** any catalog view is used
- **THEN** no request that creates, changes or removes a subscription, an install or a deployment is issued from it

#### Scenario: the trading view keeps its whole job

- **WHEN** a visitor opens the packs market
- **THEN** subscribe, install, installed-version comparison and deployment bindings all work there as before

#### Scenario: one word, one thing

- **WHEN** the catalog and the packs market both present the same species
- **THEN** the catalog labels it `功能集` and the market keeps its own `智能体市场` name — neither view calls the other's job by its own word

#### Scenario: the catalog's place survives the round trip

- **WHEN** a visitor narrows the catalog to a species and a search term, opens a material, and comes back
- **THEN** the catalog returns to that species tab and search term, not to an empty first visit

#### Scenario: one address, two states

- **WHEN** a signed-in user and an anonymous visitor open the same pack detail address
- **THEN** both see the same contents, the signed-in one additionally sees subscribe and install, and neither address carries an origin parameter
