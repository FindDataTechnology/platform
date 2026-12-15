# Review — bl-facet-settings-surface--review (round on 46b1afe6d, baseline cc1815b9e)

verdict: pass

## Dimension ① spec consistency — delta Scenarios vs actual files

Delta has 4 Requirements / 8 Scenarios. All verified against final file content (not worker's word):

- **R1 "settings opens inside the shell"** — `facet/web/src/App.tsx:51` adds `settings` to the View union; `:157` `viewFromHash` resolves `#/settings` + `#/settings/<pane>` without bouncing anonymous to intro; `:119-124` `hashSettingsPane` parses sub-hash, unknown → pairing (canonical first pane); `:527` account control carries the 「设置」 entry; `:712` renders `<SettingsView>` in-shell; `:365` `user` starts `undefined` so whoami pending paints a skeleton.
- **R1 "anonymous viewer is told the truth"** — `SettingsView.tsx:476,503,511` pairing/prefs render NeedLogin (login guidance, same threshold as `#/mine`); provider pane (`:504-510`) is viewable anonymously per D5 and its configured line is browser-local truth, never an identity claim; signed-in flash impossible because identity-gated panes wait on `user !== undefined` (prior round's block reason 1 is fixed — see test pin below).
- **R2 "code mints and expires with the same semantics"** — `SettingsView.tsx:79-95` mints via `GET /api/mp/bindcode` with `accept: application/json` (JSON branch only answers when HTML is not acceptable); `:107-130` countdown + expired state replaces the code with a refresh action; pool/TTL/single-use untouched (`pairing.js:52-73`).
- **R2 "existing QR deep links keep resolving"** — `pairing.js:57-72` keeps serving the bare page, shows the fresh code inline, then `meta refresh` + `location.replace` into `/#/settings/pairing`; JSON branch and `POST /api/app/pair` unchanged.
- **R3 "credential stays in the browser"** — `localProvider.ts:32-70` reads/writes `localStorage` only; `conversation-client.ts:852` normalizes and injects into `POST /api/session` `provider` only for that browser's session-start; no server store.
- **R3 "CLI and web stores do not silently diverge"** — no file writes anywhere in the pane path (only localStorage); test asserts own-unconfigured + no disk write semantics.
- **R3 "caller keys are refused"** — `localProvider.ts:63` + `conversation-client.ts` `normalizeByokProvider` refuse `wgk-` with `TOOL_KEY_AS_MODEL_KEY`; both call sites share one pure rule (task 3.1), negative fixture pinned.
- **R4 "one editing implementation, two doors"** — `FleetsView.tsx:241,1090-1104` keeps only a deep-link button to `#/settings/prefs`; the editor lives solely in `SettingsView.tsx:294-459` against the same `GET/POST /api/harness-prefs`; server validation `facet/cli/harness-config.mjs:160` unchanged.

## Dimension ② code quality (ponytail-review)

**Must fix:** none found.

- `SettingsView.tsx:338-348` prefs parse errors throw hardcoded Chinese (`行格式应为「名称: 值」`) inside a localized wrapper (`facetFleets.board.prefsFailed`), so es/fr/ja viewers get mixed-language copy — carried from the prior round's should-fix, still open. Should-fix, not blocking: server-side `validateHarnessPrefs` still rejects malformed values, so no data loss; copy-only.
- `localProvider.ts:74-77` `maskKey` duplicates the CLI's mask shape — deliberate (CLI cannot import web code; D3) and pinned by test; not a finding.

## Dimension ③ hard constraints

- Scope: working-tree diff vs baseline cc1815b9e names **no feature file** — the feature was delivered by commit `9cc65769b` (Dec 11), an ancestor of the baseline; this lane's only commit `46b1afe6d` adds two verify notes. `.facet-acp-sessions.json` is pre-existing dirt, not part of any change under review.
- Real data / negative control: `node --test facet/web/src/lib/localProvider.test.mjs` → **8/8 pass**, including `wgk-`/incomplete/non-http negative fixtures ("both call sites refuse, nothing is stored") and a source-level pin that the provider pane renders the skeleton while identity is pending.
- Verification chain reaches the real judge: `node scripts/check-locales.js` → rc=0, "all 7 locale bundles OK" (5 locales carry `facetShell.settings`); `openspec validate facet-settings-surface --strict` → "Change ... is valid", rc=0.
- CI: lane branch has no public-repo run (branch only on gitee; GitHub has no run for 46b1afe6d/9cc65769b/cc1815b9e — 422), so no in-lane CI. The prior round's block reason 2 (CI run `49221540133` failure on main snapshot d3ff9349b: `test-onboarding-hosted.mjs` 503 + e2e reds) is **environmentally cleared**: feature commit `9cc65769b` is an ancestor of gitee `origin/main`, and three main-branch CI runs since are green — `1c5720366a` (12-14 14:05), `9e3e0b1efa` (14:46), `a3d4c18795` (15:12), all `completed/success` (gh run list). The change's code is covered by green main CI.

## Not checked

- Live browser pairing end-to-end (task 2.3) and narrow-screen evidence (task 5.1) remain pending on the deploy environment; neither is a delta-Scenario requirement, so they do not gate this verdict.
- Gitee-side CI runs for the lane branch not queryable (private repo, no token) — relied on main-branch coverage instead.