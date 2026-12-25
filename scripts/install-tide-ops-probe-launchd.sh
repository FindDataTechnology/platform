#!/usr/bin/env bash
# Install/uninstall the user-level LaunchAgent running the external ops probe
# every 120s on this Mac (OUTSIDE the cluster). Logs: ~/.finddata/logs/tide-ops-probe.log
set -euo pipefail

LABEL="cloud.finddata.tide-ops-probe"
PLIST="${HOME}/Library/LaunchAgents/${LABEL}.plist"
LOG_DIR="${HOME}/.finddata/logs"
LOG_FILE="${LOG_DIR}/tide-ops-probe.log"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PROBE="${ROOT}/scripts/tide-ops-probe.mjs"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"

render_plist() {
  cat <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${NODE_BIN}</string>
    <string>${PROBE}</string>
  </array>
  <key>StartInterval</key><integer>120</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${LOG_FILE}</string>
  <key>StandardErrorPath</key><string>${LOG_FILE}</string>
</dict>
</plist>
PLIST
}

case "${1:---install}" in
  --print)
    render_plist
    ;;
  --uninstall)
    launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    rm -f "${PLIST}"
    echo "uninstalled ${LABEL}"
    ;;
  --install|"")
    [ -n "${NODE_BIN}" ] || { echo "node not found in PATH" >&2; exit 1; }
    mkdir -p "${HOME}/Library/LaunchAgents" "${LOG_DIR}"
    render_plist > "${PLIST}"
    launchctl bootout "gui/$(id -u)/${LABEL}" >/dev/null 2>&1 || true
    launchctl bootstrap "gui/$(id -u)" "${PLIST}"
    echo "installed ${LABEL} → ${PLIST} (StartInterval 120, log ${LOG_FILE})"
    ;;
  *)
    echo "usage: $0 [--install|--uninstall|--print]" >&2
    exit 2
    ;;
esac
