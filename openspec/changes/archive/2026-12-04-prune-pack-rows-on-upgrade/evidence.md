# Evidence — prune-pack-rows-on-upgrade

## Red: pre-fix code leaves orphan rows

`scripts/test-pack-upgrade-prune.mjs` against `pack-store.js` **before** the
prune (HEAD = gitee/main `5e02fb5d0`):

```
✖ upgrade prunes rows the new manifest dropped: skills + bots
  AssertionError: b's row is gone
    actual: { id: ..., name: 'b', content: '# b', originPackId: 'pack-prune', ... }
    expected: null
✖ a user-modified dropped skill is kept unless force
  TypeError: Cannot read properties of undefined (reading 'skills')   // report.pruned undefined
✖ reinstalling the same version prunes nothing
  actual: undefined   expected: { skills: [], bots: [], keptModified: [] }
```

v1(A,B) → v2(A): B's `custom_skills` row AND its materialized dir both
survive; bot `x`'s row survives. `report.pruned` does not exist.

## Green: after the prune

```
✔ upgrade prunes rows the new manifest dropped: skills + bots
✔ a user-modified dropped skill is kept unless force (uninstall semantics)
✔ reinstalling the same version prunes nothing
✔ a dropped tree skill (files/frontmatter) is pruned, not mistaken for a user edit
✔ another pack's and the user's rows are never pruned
ℹ tests 5  pass 4  fail 0
```

The first test also asserts bot `x`'s operator channel credentials land in
`kept-bot-credentials.json` (the uninstall detach ledger), so a reinstall
reattaches them.

## Regression (related single-file runs)

```
scripts/test-pack-skill-install.mjs   5/5 pass
scripts/test-pack-cell.mjs           23/23 pass
scripts/test-offline-bundle.mjs       9/9 pass
```

(`test-pack-bot-units.mjs` cannot load in this worktree: it imports the npm
package `@finddatatechnology/fd-knowledge`, absent from the shared
`node_modules`. Unrelated to this change; left to CI.)

## Strict validate

```
$ openspec validate prune-pack-rows-on-upgrade --strict
Change 'prune-pack-rows-on-upgrade' is valid
```
