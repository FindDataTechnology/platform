# facet-components/package Specification

## Purpose
Defines the packaging, publishing, versioning, and consumption contract for `@finddatatechnology/facet-components` as an independent npm public package, following the proven model of `@finddatatechnology/chat-kit` and `@finddatatechnology/facet-tide`.

## Requirements

### Requirement: Independent npm package with public access
The package SHALL be published to npm under scope `@finddatatechnology` with `access: public`; `package.json` SHALL declare `name: "@finddatatechnology/facet-components"`, `version` (semver), `type: "module"`, `license: "MIT"`, `publishConfig: {access: "public"}`; exports SHALL include entry points for each paradigm component, hooks, schemas, and styles.

#### Scenario: Package installs and imports in any service
- **WHEN** service runs `npm install @finddatatechnology/facet-components`
- **THEN** `import {DataTable, useResource} from "@finddatatechnology/facet-components"` works

### Requirement: Peer dependency on React only
The package SHALL declare `peerDependencies: {react: ">=18", "react-dom": ">=18"}` and SHALL declare exactly one runtime dependency, `@base-ui/react` (the accessible interaction primitives); no other peer or runtime dependencies; devDependencies for build/test only; so it works with React 18 and 19 across all consuming services.

#### Scenario: Package works with React 18 and 19
- **WHEN** service A (React 18.2) and service B (React 19.2) both install
- **THEN** both compile and run without peer dependency conflicts

#### Scenario: 依赖白名单之外的包被拒
- **WHEN** `package.json` 增加 `@base-ui/react` 之外的 runtime dependency
- **THEN** `npm --prefix packages/facet-components run verify-zero-deps` 非零退出并点名该包

### Requirement: CSS variable theming contract
The package SHALL ship `dist/styles.css` containing only CSS custom property declarations (no component styles); all component styles reference these variables; consuming services SHALL import `styles.css` and define variables on `:root` or a scoped selector; the package SHALL document every variable in `THEMING.md`.

#### Scenario: Service themes by defining root variables
- **WHEN** service imports `styles.css` and sets `:root {--fc-primary: #1d4ed8; --fc-radius: 0.5rem}`
- **THEN** all components use that blue primary and 0.5rem radius

### Requirement: Build outputs ESM + types + CSS
The build SHALL produce `dist/` with: `index.js` (ESM bundle), `index.d.ts` (TypeScript declarations), `styles.css`, `schemas/` (all JSON schemas), `docs/for-agents/` (all agent guides); `package.json` `exports` map SHALL expose all entry points.

#### Scenario: Consumer imports specific component
- **WHEN** `import {FormDialog} from "@finddatatechnology/facet-components/form-dialog"`
- **THEN** tree-shaking works; only FormDialog code included

### Requirement: Versioning and release automation
Version SHALL follow semantic versioning; `v*` tag push triggers GitHub Actions workflow: build → typecheck → test → `npm publish --access public`; `CHANGELOG.md` auto-generated from conventional commits; `fd-build-channel` extended to verify package version consistency across services.

#### Scenario: Tag push publishes to npm
- **WHEN** `git tag v1.2.0 && git push origin v1.2.0`
- **THEN** GitHub Actions runs; publishes `@finddatatechnology/facet-components@1.2.0` to npm

### Requirement: Consumption guide for each service type
The package SHALL ship `docs/consumption/` with guides for:
- React + Vite + Tailwind 4 (paas/web, fd-lex, fd-zhesi, etc.)
- React + Vite + Tailwind 3 (fd-mcp-registry/frontend)
- Astro (marketing sites — styles.css only, no React components)
each showing: install, import styles.css, define CSS variables, import components, TypeScript config.

#### Scenario: Tailwind 3 service consumes without conflict
- **WHEN** fd-mcp-registry (Tailwind 3) follows its guide
- **THEN** components render with service's Tailwind 3 theme via CSS variables

### Requirement: Zero runtime dependency guarantee
The package SHALL include a build-time check (`scripts/verify-zero-deps.mjs`) that parses `dist/index.js` and asserts every `require`/`import` is either a peer (`react` / `react-dom`) or the one allowed runtime dependency `@base-ui/react`; CI fails if any other dependency slips in.

#### Scenario: Accidental lodash import caught at build
- **WHEN** developer adds `import _ from "lodash"` in component
- **THEN** `verify-zero-deps.mjs` detects non-whitelisted import; CI fails

#### Scenario: Base UI import allowed
- **WHEN** component imports `@base-ui/react/dialog`
- **THEN** `verify-zero-deps.mjs` exits 0

### Requirement: Agent skill for discovery and usage
The package SHALL include a `.claude/skills/facet-components` skill (installed via `facet install facet-components`) that teaches agents: how to read `capability-index.json`, load schemas/guides, generate configs, and validate against schemas.

#### Scenario: Agent uses skill to build a page
- **WHEN** agent runs `/skill:facet-components` then "build a user list page with create/edit/delete"
- **THEN** agent loads DataTable + MasterDetail schemas/guides, generates valid config, outputs page code

### Requirement: Compatibility matrix in README
The package README SHALL include a compatibility matrix: React 18/19 ✅, Tailwind 3/4 ✅, Astro (CSS only) ✅, Next.js ✅, Vite ✅, Webpack ✅; known limitations documented.

#### Scenario: Service checks compatibility before adopting
- **WHEN** team reads README matrix
- **THEN** confirms their stack (React 19, Tailwind 4, Vite) is ✅

### Requirement: Published package and no source-bridge consumption
`@finddatatechnology/facet-components` SHALL be published to npm at a version ≥1.0.1 containing `dist/`, `schemas/`, `docs/for-agents/`, `skills/`; paas/web SHALL consume the npm dependency and MUST NOT keep a vite alias to `../packages/facet-components/src` or a hand-written `web/src/facet-components.d.ts`.

#### Scenario: npm registry 可查到发布物
- **WHEN** 运行 `npm view @finddatatechnology/facet-components version`
- **THEN** 返回 ≥1.0.1 的版本号且非 404；`npm pack --dry-run` 清单含 dist、schemas、docs/for-agents、skills

#### Scenario: paas/web 走 npm 依赖
- **WHEN** 检查 `web/vite.config.ts`、`web/tsconfig.json`、`web/src/facet-components.d.ts` 并运行 `npm --prefix web run build`
- **THEN** 不存在源码 alias 与手写 d.ts；build 与 typecheck 退出 0
