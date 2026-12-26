#!/usr/bin/env bash
# Install/uninstall a user-level LaunchAgent that keeps Goal Loop waiting goals
# moving on this Mac (outside the cluster).
#
# Modes:
#   --mode watch     (default) KeepAlive resident `facet goal continue --all --watch`
#   --mode interval  StartInterval `facet goal continue --all --due-only`
#
# Logs: ~/.finddata/logs/<label>.log / .err.log
# Usage: scripts/install-goal-continue-launchd.sh [--install|--print|--uninstall]
#          [--space tide] [--repo <dir>] [--mode watch|interval] [--interval 120]
#          [--poll-ms 60000] [--harness doubao-acp] [--label <label>] [--node-bin <node>]
set -euo pipefail

ACTION="--install"
LABEL="cloud.finddata.facet-goal-continue"
SPACE="tide"
MODE="watch"
INTERVAL=120
POLL_MS=60000
HARNESS=""
REPO="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

usage() {
  sed -n '2,13p' "$0"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --install|--print|--uninstall) ACTION="$1"; shift ;;
    --space) SPACE="${2:?missing --space value}"; shift 2 ;;
    --repo) REPO="${2:?missing --repo value}"; shift 2 ;;
    --mode) MODE="${2:?missing --mode value}"; shift 2 ;;
    --interval) INTERVAL="${2:?missing --interval value}"; shift 2 ;;
    --poll-ms) POLL_MS="${2:?missing --poll-ms value}"; shift 2 ;;
    --harness) HARNESS="${2:?missing --harness value}"; shift 2 ;;
    --label) LABEL="${2:?missing --label value}"; shift 2 ;;
    --node-bin) NODE_BIN="${2:?missing --node-bin value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

case "$MODE" in
  watch|interval) ;;
  *) echo "invalid --mode: ${MODE} (expected watch|interval)" >&2; exit 2 ;;
esac
case "$INTERVAL" in
  ''|*[!0-9]*) echo "--interval must be a positive integer" >&2; exit 2 ;;
esac
case "$POLL_MS" in
  ''|*[!0-9]*) echo "--poll-ms must be a positive integer" >&2; exit 2 ;;
esac

CLI="${REPO}/facet/cli/facet.js"
if [ "$ACTION" != "--print" ] && [ ! -f "$CLI" ]; then
  echo "facet CLI not found at ${CLI}; pass --repo <checkout>" >&2
  exit 1
fi
if [ "$ACTION" != "--print" ] && [ -z "$NODE_BIN" ]; then
  echo "node not found in PATH; pass --node-bin <node>" >&2
  exit 1
fi

PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="${HOME}/.finddata/logs"
OUT_LOG="${LOG_DIR}/${LABEL}.log"
ERR_LOG="${LOG_DIR}/${LABEL}.err.log"

xml_escape() {
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

env_entry() {
  local key="$1" val="${2:-}"
  [ -n "$val" ] || return 0
  printf '    <key>%s</key><string>%s</string>\n' "$key" "$(xml_escape "$val")"
}

render_plist() {
  local args=()
  args+=("<string>$(xml_escape "$NODE_BIN")</string>")
  args+=("<string>$(xml_escape "$CLI")</string>")
  args+=("<string>goal</string>" "<string>continue</string>" "<string>--all</string>")
  if [ "$MODE" = "watch" ]; then
    args+=("<string>--watch</string>" "<string>--poll-ms</string>" "<string>${POLL_MS}</string>" "<string>--progress</string>")
  else
    args+=("<string>--due-only</string>")
  fi
  args+=("<string>--space</string>" "<string>$(xml_escape "$SPACE")</string>")
  if [ -n "$HARNESS" ]; then
    args+=("<string>--harness</string>" "<string>$(xml_escape "$HARNESS")</string>")
  fi
  local schedule
  if [ "$MODE" = "watch" ]; then
    schedule='  <key>KeepAlive</key><true/>
  <key>RunAtLoad</key><true/>'
  else
    schedule="  <key>StartInterval</key><integer>${INTERVAL}</integer>
  <key>RunAtLoad</key><true/>"
  fi
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml_escape "$LABEL")</string>
  <key>ProgramArguments</key>
  <array>
    $(printf '%s\n    ' "${args[@]}")
  </array>
  <key>WorkingDirectory</key><string>$(xml_escape "$REPO")</string>
  <key>EnvironmentVariables</key>
  <dict>
$(env_entry HOME "$HOME")
$(env_entry PATH "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")
$(env_entry FACET_ROOT "${FACET_ROOT:-$HOME/.facet}")
$(env_entry FACET_GOAL_DATABASE_URL "${FACET_GOAL_DATABASE_URL:-}")
$(env_entry FACET_WORK_STORE_URL "${FACET_WORK_STORE_URL:-}")
$(env_entry FACET_WORK_STORE_BACKEND "${FACET_WORK_STORE_BACKEND:-}")
$(env_entry FACET_WORK_SPACE "${FACET_WORK_SPACE:-}")
  </dict>
${schedule}
  <key>StandardOutPath</key><string>$(xml_escape "$OUT_LOG")</string>
  <key>StandardErrorPath</key><string>$(xml_escape "$ERR_LOG")</string>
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
  --install)
    mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
    render_plist > "$PLIST"
    launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    launchctl kickstart -k "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    if [ "$MODE" = "watch" ]; then
      echo "installed ${LABEL} → ${PLIST} (KeepAlive watch, space ${SPACE}, log ${OUT_LOG})"
    else
      echo "installed ${LABEL} → ${PLIST} (StartInterval ${INTERVAL}s due-only, space ${SPACE}, log ${OUT_LOG})"
    fi
    ;;
esac