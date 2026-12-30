#!/bin/bash
# Run the two-step eval replay from the active immutable FACET release.
set -euo pipefail
cd "${FACET_RELEASE_DIR:-$(cd "$(dirname "$0")/.." && pwd)}"
node scripts/tide-eval-replay.mjs build --days 14 --limit 30
node scripts/tide-eval-replay.mjs run --quiet --timeout-ms 90000
