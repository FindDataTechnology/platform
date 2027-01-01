#!/usr/bin/env bash
# Install/uninstall the user-level LaunchAgent that runs the frontend CI
# evidence ingest loop every 5 minutes on this Mac.
#
#   scripts/install-frontend-ci-evidence-ingest-launchd.sh [--install|--print|--uninstall]
#     [--workspace <tide-checkout>] [--evidence-root <facet-evidence-dir>]
#     [--repo <owner/name>] [--remote <git-remote>] [--interval 300] [--node-bin <node>]
#
# One ingest cycle (scripts/frontend-ci-evidence-ingest.mjs):
#   newest successful GitHub `frontend-evidence.yml` run on main
#   → download the generated `frontend-ci-evidence` package
#   → validate manifest schema / run commit / blueprint criteriaHash fail-closed
#   → refresh docs/verification/frontend-ci/ (README, tutorial, customer-view)
#   → merge product-blueprints/frontend-solution.evidence.json
#   → import `verify-evidence-bundle-frontend-ci-evidence` into FACET_EVIDENCE_DIR
#   → commit ONLY those evidence paths and push to <remote> main.
#
# Logs: ~/.facet/logs/frontend-ci-evidence-ingest.log
set -euo pipefail

ACTION="--install"
LABEL="cloud.finddata.frontend-ci-evidence-ingest"
INTERVAL=300
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKSPACE="${FRONTEND_CI_EVIDENCE_INGEST_WORKSPACE:-${ROOT}}"
EVIDENCE_ROOT="${FACET_EVIDENCE_DIR:-}"
GH_REPO="FindDataTechnology/platform"
REMOTE="origin"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
LOG_DIR="${HOME}/.facet/logs"
LOG_FILE="${LOG_DIR}/frontend-ci-evidence-ingest.log"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
SCRIPT="${ROOT}/scripts/frontend-ci-evidence-ingest.mjs"

usage() {
  sed -n '2,22p' "$0"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --install|--print|--uninstall) ACTION="$1"; shift ;;
    --workspace) WORKSPACE="${2:?missing --workspace value}"; shift 2 ;;
    --evidence-root) EVIDENCE_ROOT="${2:?missing --evidence-root value}"; shift 2 ;;
    --repo) GH_REPO="${2:?missing --repo value}"; shift 2 ;;
    --remote) REMOTE="${2:?missing --remote value}"; shift 2 ;;
    --interval) INTERVAL="${2:?missing --interval value}"; shift 2 ;;
    --node-bin) NODE_BIN="${2:?missing --node-bin value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$INTERVAL" in
  ''|*[!0-9]*) echo "--interval must be a positive integer" >&2; exit 2 ;;
esac

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g' -e "s/'/\&apos;/g"
}

render_plist() {
  local args=()
  args+=("<string>$(xml_escape "${NODE_BIN:-node}")</string>")
  args+=("<string>$(xml_escape "$SCRIPT")</string>")
  args+=("<string>--workspace</string>" "<string>$(xml_escape "$WORKSPACE")</string>")
  if [ -n "$EVIDENCE_ROOT" ]; then
    args+=("<string>--evidence-root</string>" "<string>$(xml_escape "$EVIDENCE_ROOT")</string>")
  fi
  args+=("<string>--repo</string>" "<string>$(xml_escape "$GH_REPO")</string>")
  args+=("<string>--remote</string>" "<string>$(xml_escape "$REMOTE")</string>")
  local env_lines=(
    "    <key>HOME</key><string>$(xml_escape "$HOME")</string>"
    "    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>"
    "    <key>PLATFORM_SKIP_WEB_BUILD</key><string>1</string>"
  )
  if [ -n "$EVIDENCE_ROOT" ]; then
    env_lines+=("    <key>FACET_EVIDENCE_DIR</key><string>$(xml_escape "$EVIDENCE_ROOT")</string>")
  fi
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml_escape "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
$(printf '%s\n' "${args[@]}" | sed 's/^/    /')
  </array>
  <key>WorkingDirectory</key><string>$(xml_escape "$WORKSPACE")</string>
  <key>EnvironmentVariables</key>
  <dict>
$(printf '%s\n' "${env_lines[@]}")
  </dict>
  <key>StartInterval</key><integer>${INTERVAL}</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$(xml_escape "$LOG_FILE")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$LOG_FILE")</string>
</dict>
</plist>
PLIST
}

case "$ACTION" in
  --print)
    render_plist
    ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    rm -f "$PLIST"
    echo "uninstalled ${LABEL}"
    ;;
  --install|"")
    [ -n "$NODE_BIN" ] || { echo "node not found in PATH; pass --node-bin <node>" >&2; exit 1; }
    [ -d "$WORKSPACE" ] || { echo "workspace not found: ${WORKSPACE}; pass --workspace <tide-checkout>" >&2; exit 1; }
    [ -f "$SCRIPT" ] || { echo "ingest script missing: ${SCRIPT}" >&2; exit 1; }
    mkdir -p "${HOME}/Library/LaunchAgents" "${LOG_DIR}"
    render_plist > "$PLIST"
    launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    launchctl kickstart -k "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    echo "installed ${LABEL} → ${PLIST} (StartInterval ${INTERVAL}s, workspace ${WORKSPACE}, remote ${REMOTE}, log ${LOG_FILE})"
    ;;
esac
