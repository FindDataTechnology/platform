# tide fleet capacity: the three aligned numbers

## Purpose

tide's parallelism is governed by THREE numbers that must agree: the wave's
`capacity` (how many tasks a wave admits), the session budget's
`maxChildrenPerSession` (how many child sessions one conductor session may fan
out), and the `--limit` default on `tide dispatch` / `tide-run-backlog` (how many
tasks one dispatch pass takes). Today they happen to be 4 / 4 / 4 but nothing
enforces that — this capability makes the agreement a machine-checked contract.

A fleet lane is one open wave; the number of CONCURRENT lanes is bounded by the
session budget's `maxLive` (default 7). Raising any of these is a capacity
decision, not a tuning knob: change the flag default, the env var, and the
deployment config together, or the actual fan-out silently disagrees with what
the operator believes.

## ADDED Requirements

### Requirement: The three parallelism numbers agree

The system SHALL keep the `--limit` default of `tide dispatch` and
`tide-run-backlog` equal to `sessionBudgetLimits().maxChildrenPerSession`. A
mismatch SHALL be reported by a dedicated verification script
(`scripts/verify-fleet-capacity-alignment.mjs`) that exits non-zero and names the
two values, so a change to either side without the other fails CI rather than
silently narrowing or widening fan-out.

#### Scenario: A drifted flag default is caught

- **WHEN** `--limit` defaults to 8 while `maxChildrenPerSession` stays 4
- **THEN** the verification script exits non-zero and names both values

#### Scenario: Aligned values pass

- **WHEN** both are 4 (or both are changed together)
- **THEN** the script exits zero

### Requirement: Lane concurrency is bounded by maxLive

The system SHALL bound the number of concurrent fleet lanes by the session
budget's `maxLive` (default 7), and the verification script SHALL report the
current value so an operator can see the ceiling rather than infer it.

#### Scenario: The ceiling is readable

- **WHEN** the verification script runs
- **THEN** it prints `maxLive` alongside the capacity/limit values
