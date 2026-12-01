# Spec Delta

## ADDED Requirements

### Requirement: A shared component holds on every host it renders in

A component that renders in more than one product host (the 壹座 workbench and the 谦面 standalone site, or the mini-program) SHALL satisfy the foundation contract on every host. A change made for one host MUST NOT introduce a host-conditional visual or interaction branch that only that host receives; when a surface needs a different presentation, the difference SHALL live in the host's shell, not in the shared primitive.

#### Scenario: no host-only visual branch

- **WHEN** a shared primitive or packs/studio/console component renders in both the 壹座 workbench and the 谦面 site
- **THEN** no unregistered host-conditional styling changes its appearance between the two hosts

#### Scenario: both hosts are accepted

- **WHEN** a shared component is refined
- **THEN** the change is verified on both product hosts before release, and a failure on either host blocks the change

#### Scenario: host-specific needs stay in the shell

- **WHEN** one host needs a presentation the other should not inherit
- **THEN** the difference is implemented in that host's shell or wrapper, not by forking the shared component's visual rules

### Requirement: Shared-component refinements keep the foundation gates green

A refinement that touches shared primitives, packs surfaces, the studio page, or console components SHALL keep the foundation's automated gates green: locale parity across the five locales, shell-label guards where they apply, and the design lint ratchet. Clearing a gate by widening a baseline or registering an exception SHALL be treated as a behavior change, not a formatting fix.

#### Scenario: gates stay green after a shared refinement

- **WHEN** a shared component is refined and released
- **THEN** locale parity, the applicable label guards, and the design lint ratchet all pass without new baseline exceptions

#### Scenario: a baseline change is deliberate

- **WHEN** a refinement would require widening a lint or label baseline
- **THEN** that widening is recorded with its reason in the change, not added silently to make the gate pass
