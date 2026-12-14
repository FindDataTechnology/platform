#!/bin/bash
# post-push hook: after a landing on gitee/main, make the public CI repo judge it.
#
# WHY
# ---
# GitHub Actions live on the public mirror; the work lands on Gitee. Nothing
# connected them, so 2026-11-13→17 accumulated four days of commits with CI
# never executing — every gate "green" because it never ran.
#
# WHAT IT DOES (and refuses to do)
# --------------------------------
#   * runs only when the pushed ref is refs/heads/main and commits actually
#     landed (a force update to an older state is ignored);
#   * checks whether the public repo already contains that commit — if yes it
#     exits silently, so a push that changed nothing costs nothing;
#   * otherwise cuts a snapshot and publishes it (publish-ci-mirror.mjs), which
#     is the SAME two commands a human runs by hand — no second code path;
#   * NEVER blocks the push: any failure prints a warning and exits 0. A gate
#     that can fail a landing is worse than a stale mirror.
#
# INSTALL (once, per clone):
#   ln -sf ../../scripts/hooks/post-push-ci-mirror.sh .git/hooks/post-push
#   chmod +x .git/hooks/post-push
#
# It is deliberately NOT installed automatically: a hook that publishes to a
# public repository must be an explicit opt-in by whoever owns the clone.

set -u

ZERO=0000000000000000000000000000000000000000
REF="${1:-}"
LOCAL_SHA="${2:-}"
REMOTE_SHA="${3:-}"

# Only main, and only a real landing.
[ "$REF" = "refs/heads/main" ] || exit 0
[ -n "$LOCAL_SHA" ] && [ "$LOCAL_SHA" != "$ZERO" ] || exit 0
# A force-push to an older commit, or a delete, is not a landing to mirror.
[ "$REMOTE_SHA" = "$ZERO" ] || exit 0

ROOT="$(git rev-parse --show-toplevel 2>/dev/null)" || exit 0

say() { printf '\033[36m[ci-mirror]\033[0m %s\n' "$*"; }
warn() { printf '\033[33m[ci-mirror] %s\033[0m\n' "$*" >&2; }

# Already current? Then this push changed nothing the gates need to see.
if node "$ROOT/scripts/check-ci-mirror.mjs" >/dev/null 2>&1; then
  exit 0
fi

say "public CI repo does not contain $LOCAL_SHA — publishing a snapshot…"

# CI_MIRROR_DRY_RUN=1 stops after the snapshot is cut: proof the plan is right
# without writing to a public repository. Same switch shape as the two scripts.
if [ "${CI_MIRROR_DRY_RUN:-0}" = "1" ]; then
  say "dry-run: snapshot then stop (nothing pushed)"
  node "$ROOT/scripts/make-public-snapshot.mjs" --init >/tmp/ci-mirror-snapshot.log 2>&1 || {
    warn "snapshot refused — see /tmp/ci-mirror-snapshot.log"
    exit 0
  }
  say "snapshot ready; would now run publish-ci-mirror.mjs"
  exit 0
fi

# Same two steps a human runs; if either fails we say so and let the push stand.
if ! node "$ROOT/scripts/make-public-snapshot.mjs" --init >/tmp/ci-mirror-snapshot.log 2>&1; then
  warn "snapshot refused — see /tmp/ci-mirror-snapshot.log"
  warn "the push itself SUCCEEDED; the CI mirror is now behind"
  exit 0
fi

if ! node "$ROOT/scripts/publish-ci-mirror.mjs" >>/tmp/ci-mirror-snapshot.log 2>&1; then
  warn "publish failed — see /tmp/ci-mirror-snapshot.log"
  warn "the push itself SUCCEEDED; run scripts/publish-ci-mirror.mjs by hand"
  exit 0
fi

say "done — CI / miniapp-ci / app-build will judge $LOCAL_SHA"
say "watch: gh run list -R FindDataTechnology/platform --limit 5"
exit 0
