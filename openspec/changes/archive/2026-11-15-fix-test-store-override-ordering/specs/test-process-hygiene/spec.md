## ADDED Requirements

### Requirement: Store overrides are applied before the module that binds them is loaded

A test script that redirects on-disk state through an environment variable (such as `CRON_STORAGE_PATH` or `DB_PATH`) SHALL assign that variable before any module which resolves the path at evaluation time is loaded. Because static `import` declarations are evaluated before any statement in the importing module's body, a script SHALL load such a module with a dynamic `import()` placed after the assignment; it SHALL NOT reach the module through a static import that precedes it.

Consequently, a test run SHALL confine its store state to the throwaway directory the script allocated, and SHALL leave the repository working tree's own store untouched — for the whole lane, not merely for one file. Assertions SHALL NOT depend on state left behind by another test file, and a test file SHALL start from an empty store regardless of what ran before it.

#### Scenario: A redirected store lands in the throwaway root

- **WHEN** a test script sets `CRON_STORAGE_PATH` (and `DB_PATH`) to a freshly created temporary root and then runs, loading the task engine and the cron module afterwards
- **THEN** the store file SHALL be created under that temporary root, and the repository working tree's `cron-store/jobs.json` SHALL be left byte-identical with an unchanged modification time

#### Scenario: No state is inherited from a previously run file

- **WHEN** two test files in the lane run one after the other, each allocating its own temporary root
- **THEN** the second file's engine SHALL start from an empty store rather than loading the first file's tasks

#### Scenario: The whole lane leaves no store residue in the working tree

- **WHEN** every `scripts/test-cron-*.mjs` and `scripts/test-task-engine*.mjs` file has run in sequence
- **THEN** the repository working tree's store file SHALL have the same size and modification time as before the lane started
