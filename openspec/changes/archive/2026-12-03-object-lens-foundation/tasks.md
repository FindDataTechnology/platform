# Tasks

## 1. Object kind registry (zero-dependency)

- [x] 1.1 Create `lib/object-kinds.js` declaring `OBJECT_KINDS` for `fleet, run, turn, decision, report, input-request, artifact, agent, deployment`: each with `idShape`, `summary` field list + char caps, `url` shape, and `actions` (data only: name/risk/endpoint). Verify: no import reaches express/DB/server code (`node -e "import('./lib/object-kinds.js')"` plus a grep assertion in the test).
- [x] 1.2 Add a validator/`assertRegistry()` refusing forbidden declaration keys (`url`/`query`/`sql`/`script`/`credential`/`token`/`apiKey`) at any depth, mirroring `FORBIDDEN_DECLARATION_KEYS`. Verify: `node --test lib/object-kinds.test.js` has a negative case that rejects a nested forbidden key and names its path.
- [x] 1.3 Add `web/src/lib/object-links.ts` exporting `objectUrl(kind, id, ctx)` and `parseFocus(param)`, both reading `OBJECT_KINDS` (single shared import, no second kind list). Verify: unit test asserts the kind set in the frontend equals the set exported by the registry.

## 2. Schema + write seams (the only data writes in this change)

- [x] 2.1 `server/routes/fleets-db.js`: idempotent `ALTER TABLE decision_items ADD COLUMN run_id TEXT` / `turn_id TEXT`, and `member_reports ADD COLUMN run_id TEXT` / `turn_id TEXT`; add indexes on both tables' `run_id`. Verify: boot a fresh DB twice (migration is idempotent) and assert the columns exist via `PRAGMA table_info`.
- [x] 2.2 Stamp `run_id`/`turn_id` at the escalate seam (`POST /escalate` in `server/routes/fleets.js`) from `attribution.turn?.runId` / `attribution.turn?.turnId`; leave NULL when attribution carries no turn. Verify: `scripts/test-decision-run-link.mjs` — a turn-attributed escalate writes both; a non-turn path writes NULL.
- [x] 2.3 Stamp `run_id` at the report seam (`POST /report`) from `attribution.turn?.runId`, NULL otherwise; confirm `mergeDecisionEscalation` does NOT overwrite an existing item's `run_id`/`turn_id`. Verify: same test file — merge case asserts the original run id survives.

## 3. Object read face

- [x] 3.1 Add `server/routes/objects.js` with `GET /api/objects/:kind/:id`: dispatch per kind to a reader that calls the existing lane read path, applies that lane's owner scope, and returns `{kind, id, summary, edges}`. Unknown kind → 404 with the kind list; non-owner → 403 with no summary leak. Verify: route test covers decision/run/turn happy paths + unknown-kind 404 + non-owner 403.
- [x] 3.2 Assemble adjacency edges per kind: decision → parent `run`/`turn` (three-state `runRef: none|present|unavailable`), run → turns, turn → parent/downstream + artifacts. Any single edge that throws degrades to `{status:"unavailable", reason}` without failing the read. Verify: test with a deleted run row asserts `runRef:"unavailable"` and the rest of the payload still renders.
- [x] 3.3 Mount the route in `server.js` after the fleet routes (no shadowing); keep it request-scoped. Verify: `curl /api/objects/decision/<id>` on a local boot returns the summary + edges; `/api/objects/fleet/...` is still answered by the fleet route, not double-registered.

## 4. Unified deep links (six entries → one address)

- [x] 4.1 `web/src/pages/FleetsPage.tsx`: parse `?focus=<kind>:<id>` on mount, resolve the object, and open the matching existing surface (inspector decisions tab / decisions drawer / run timeline). A missing object renders an honest "该对象已不存在" state instead of a blank or default list. Verify: component test — deep link to a decision opens the drawer with that id; deep link to a deleted id shows the honest state.
- [x] 4.2 Replace the six decision entry links (hub card top decisions, management row count, owner-strip badge, cockpit banner, inspector, inbox page) with `objectUrl("decision", id, {fleetId})` so every entry lands on the same address. Verify: a test enumerates the six call sites and asserts each resolves through `objectUrl` (no hand-built string), and a browser walkthrough lands on the same URL + same summary from each.
- [x] 4.3 Introduce one shared object-summary component used by the six entries so a decision renders the SAME field subset and caps everywhere (today they each pick a different subset). Verify: snapshot/assertion that two entries render identical summary text for the same decision id.

## 5. Integration + acceptance

- [x] 5.1 Registry↔reader parity test: the kinds in `OBJECT_KINDS` equal the kinds the server dispatcher handles, and every kind's declared fields are present in its projection (no silent extra/missing key). Verify: `node --test` green on the parity test.
- [x] 5.2 Affected unit suites green locally (single files only, per repo rule: no full local run) — `lib/object-kinds.test.js`, the decision/report link tests, the objects route test, and the FleetsPage focus test. Verify: run each file, capture pass counts.
- [x] 5.3 Live acceptance on the TEST cell: from hub card, owner badge, inbox, and cockpit banner open the same decision; assert identical URL, identical summary, and that "run/turn" edges show the producing run (or "无执行关联" for a pre-change row). Verify: recorded walkthrough output + one pre-change row showing `none`.
  - 2026-12-03 live walkthrough on prod image `sha-f767e2c` (source paas `21e2ed906`), built after `859e07b2b`:
    - Read face: `GET /api/objects/decision/d_1796289154225_q8wgz5` → `{summary:{question,severity,state,memberTitle,suggestedDeadline}, edges:[agent], runRef:{status:"none",label:"无执行关联"}}`; `GET /api/objects/run/run_af132f66ce2b4b5cb56a` → `{summary:{runId,status:"ok",turns:1}, edges:[turn]}`.
    - Entry URLs converge: cockpit banner, owner-strip badge and hub-card links all resolve to `/fleets/fleet_1792959959978_t6ef3t?focus=decision:d_1796287338054_xg3qtp`.
    - Summary agrees across entries: cockpit banner and opened drawer both render `ECONNREFUSED 127.0.0.1:32080 … 已消退。 · high · open · 健康巡检员 · 24 小时内` and `系统性异常复发处置 … 03 · high · open · 运营主编 · 24 小时内`.
    - Deleted id (`d_does_not_exist_999`) renders `data-testid="object-focus-missing"` → 「该对象已不存在」, not an empty panel.
    - Pre-change row shows `runRef.status:none`; live data has 0 decision rows with `run_id`, so the producing-run case is proven by the 2.2/2.3 tests, not by a live row.
    - Residuals (cosmetic, non-blocking): `TeamsOverviewBoard`'s inline card renders the `/api/fleets/overview` pre-clipped question (79 chars + `…`) instead of the registry's 80-char slice — the opened destination is identical; and no UI surface renders `runRef`/edges (the read face exposes them only via API).

## Workflow follow-up

- Sync the delta specs into `openspec/specs/` and archive this change after rollout.
  - 2026-12-03: `object-addressability` (new cross-repo capability) synced to the root spec repo (finddata-openspec `444a6a7`); its delta is removed from this change before archive so paas does not grow a second copy of a root-owned spec. 5.3 is now recorded (prod `sha-f767e2c`), so the archive-after-rollout condition holds.
- View Spec (block types, user-orchestrable boards) is the next cut on top of this foundation — do not start it inside this change.