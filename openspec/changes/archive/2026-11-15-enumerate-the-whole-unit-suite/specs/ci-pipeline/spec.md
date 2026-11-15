## MODIFIED Requirements

### Requirement: Unit tests are machine-independent

All unit tests SHALL resolve dependencies through repo-relative paths, with no absolute paths tied to a
specific developer machine. `npm run test:unit` SHALL pass on a clean checkout on any machine.

The unit suite SHALL be enumerated as the **union of every directory that holds unit tests**, not as a
single glob: `scripts/test-*.mjs`, `lib/*.test.js`, `test/*.test.mjs`, and `agent-runner/test/*.test.mjs`.
`npm run test:unit` and the CI shards SHALL both derive from that one enumeration, so the local suite and
the sharded lane can never drift apart. A test file added to a listed directory SHALL join the suite
without anyone editing a list.

A test file that cannot run under `node --test` SHALL declare it in its first lines
(`// lane-skip: <reason>`), and every skip SHALL be named in the lane's output. A `*.test.*` file under
the repository that is in neither the enumeration nor a directory owned by another lane is a **defect**:
existing without running is how two files sat broken and unnoticed (one had never executed at all).

#### Scenario: fresh clone

- **WHEN** a developer clones the repository to an arbitrary path and runs `npm run test:unit`
- **THEN** all unit tests SHALL pass without module-not-found errors

#### Scenario: 新增一个测试文件自动进车道

- **WHEN** a new `*.test.*` file is added under a listed directory (`scripts/`, `lib/`, `test/`,
  `agent-runner/test/`)
- **THEN** the suite enumeration SHALL include it with no list edit
- **AND** the shard split SHALL still be an exact partition (no duplicate, no omission)

#### Scenario: 车道外的测试文件是缺陷

- **WHEN** a `*.test.*` file exists outside the enumeration and outside a directory owned by another lane
- **THEN** the coverage gate SHALL fail and name the file
- **AND** it MUST NOT pass by treating "fewer tests ran" as success

#### Scenario: 不能在本车道跑的测试必须自己声明

- **WHEN** a test file in a listed directory cannot run under `node --test` in this lane
- **THEN** it SHALL carry a `// lane-skip: <reason>` marker
- **AND** the lane SHALL print the skipped file with no default silence

### Requirement: 非 web 客户端纳入 ubuntu 经济门

CI SHALL cover the non-web clients with offline gates that run exclusively on `ubuntu-*` runners: for the
Expo mobile app (`app/`), lint → typecheck (`tsc --noEmit`) → unit tests; for the WeChat mini-program
(`miniapp/`), typecheck → **its whole `test:unit` set**. The miniapp suite SHALL be enumerated by directory
glob rather than a hand-maintained list of paths, so a new test file joins without an edit. These gates
SHALL trigger when the client or the shared core changes (`app/**`, `miniapp/**`, `packages/core/**`, or the
workflow files themselves), and a failure in any of them SHALL fail the overall CI status.

#### Scenario: 共享 core 变更触发双端门禁

- **WHEN** a pull request or push to `main` touches `packages/core/**`
- **THEN** the mobile app gates (lint/typecheck/unit) and the miniapp gates (typecheck/unit) SHALL run and
  report a combined failing status if any client gate fails

#### Scenario: 移动 app 类型错误被拦截

- **WHEN** a change introduces a TypeScript error under `app/`
- **THEN** the CI app typecheck step SHALL fail the workflow before any APK or emulator leg starts

#### Scenario: miniapp 类型错误被拦截

- **WHEN** a change introduces a TypeScript error under `miniapp/`
- **THEN** the CI miniapp typecheck step SHALL fail the workflow

#### Scenario: miniapp 新增测试文件自动进 CI

- **WHEN** a new `*.test.mjs` file is added under `miniapp/src/`
- **THEN** the miniapp CI unit step SHALL run it with no list edit
- **AND** the step MUST NOT remain limited to a single hand-picked test file
