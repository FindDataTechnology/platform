# facet-components/package Specification

## MODIFIED Requirements

### Requirement: Peer dependency on React only
The package SHALL declare `peerDependencies: {react: ">=18", "react-dom": ">=18"}` and SHALL declare exactly one runtime dependency, `@base-ui/react` (the accessible interaction primitives); no other peer or runtime dependencies; devDependencies for build/test only; so it works with React 18 and 19 across all consuming services.

#### Scenario: Package works with React 18 and 19
- **WHEN** service A (React 18.2) and service B (React 19.2) both install
- **THEN** both compile and run without peer dependency conflicts

#### Scenario: 依赖白名单之外的包被拒
- **WHEN** `package.json` 增加 `@base-ui/react` 之外的 runtime dependency
- **THEN** `npm --prefix packages/facet-components run verify-zero-deps` 非零退出并点名该包

### Requirement: Zero runtime dependency guarantee
The package SHALL include a build-time check (`scripts/verify-zero-deps.mjs`) that parses `dist/index.js` and asserts every `require`/`import` is either a peer (`react` / `react-dom`) or the one allowed runtime dependency `@base-ui/react`; CI fails if any other dependency slips in.

#### Scenario: Accidental lodash import caught at build
- **WHEN** developer adds `import _ from "lodash"` in component
- **THEN** `verify-zero-deps.mjs` detects non-whitelisted import; CI fails

#### Scenario: Base UI import allowed
- **WHEN** component imports `@base-ui/react/dialog`
- **THEN** `verify-zero-deps.mjs` exits 0

## ADDED Requirements

### Requirement: Published package and no source-bridge consumption
`@finddatatechnology/facet-components` SHALL be published to npm at a version ≥1.0.1 containing `dist/`, `schemas/`, `docs/for-agents/`, `skills/`; paas/web SHALL consume the npm dependency and MUST NOT keep a vite alias to `../packages/facet-components/src` or a hand-written `web/src/facet-components.d.ts`.

#### Scenario: npm registry 可查到发布物
- **WHEN** 运行 `npm view @finddatatechnology/facet-components version`
- **THEN** 返回 ≥1.0.1 的版本号且非 404；`npm pack --dry-run` 清单含 dist、schemas、docs/for-agents、skills

#### Scenario: paas/web 走 npm 依赖
- **WHEN** 检查 `web/vite.config.ts`、`web/tsconfig.json`、`web/src/facet-components.d.ts` 并运行 `npm --prefix web run build`
- **THEN** 不存在源码 alias 与手写 d.ts；build 与 typecheck 退出 0