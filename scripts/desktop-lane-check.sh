#!/bin/bash
# desktop lane daily reconciliation (harden-desktop-release-lane 4.2):
#
# Three sides must agree — the public lane clients actually read, the relay
# image CI pushed, and channel.json (the release marker written beside them):
#
#   public lane latest.yml  ==  tailnet fallback lane latest.yml  ==  channel.json
#
# Two-sided checking is what let a `-test` build sit on the lane for three weeks
# while the site said 1.3.27: both sides were wrong in the SAME way, so "they
# match" read as healthy. A pre-release marker on any side is a failure on its
# own.
#
# The relay image (hkccr :current) is transport, not a client-facing surface —
# desktop-lane-sync already hard-fails after three consecutive pull failures.
#
# Consumers: exit code + the LANE-CHECK marker in /var/log/desktop-lane-check.log
# (RELEASE_CHECKLIST: tail -5 /var/log/desktop-lane-check.log).
#
# Local/test seam: DESKTOP_LANE_RELAY_YML=<file|url> replaces the docker pull,
# and the three URLs are overridable, so the decision is testable without the
# registry (scripts/test-desktop-lane-check.mjs).
set -euo pipefail
PUBLIC_LANE="${DESKTOP_LANE_PUBLIC:-https://platform.finddatatech.cloud/dl/platform/lane/latest.yml}"
TAILNET_LANE="${DESKTOP_LANE_TAILNET:-http://100.64.0.10:9000/yizuo-desktop/latest.yml}"
CHANNEL="${DESKTOP_LANE_CHANNEL:-https://platform.finddatatech.cloud/dl/platform/lane/channel.json}"
LOG="${DESKTOP_LANE_LOG:-/var/log/desktop-lane-check.log}"
log(){ echo "$(date -Is) $*" >> "$LOG"; }

ver_of(){ grep -m1 '^version:' "$1" 2>/dev/null | awk '{print $2}' || true; }
# A lane is a SET of platform metadata files; every one that exists must carry
# the same version, or two platforms are offered two different releases.
vers_of(){ grep -h -m1 '^version:' "$@" 2>/dev/null | awk '{print $2}' | sort -u | tr '\n' ' ' | sed 's/ $//'; }
fetch(){ # fetch <url|file> <dest>; 0 on success
  case "$1" in
    file://*) cp "${1#file://}" "$2" 2>/dev/null ;;
    *) curl -sS -m 10 -o "$2" "$1" 2>/dev/null ;;
  esac
}

WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT

fetch "$PUBLIC_LANE" "$WORK/public.yml" || true
public_ver=$(ver_of "$WORK/public.yml")
[ -n "$public_ver" ] || { log "LANE-CHECK FAIL public lane unreadable ($PUBLIC_LANE)"; exit 1; }
# Cross-platform consistency: probe the sibling metadata files of the SAME lane.
PUBLIC_BASE="${PUBLIC_LANE%/*}"
for sib in latest-mac.yml latest-linux.yml; do
  fetch "$PUBLIC_BASE/$sib" "$WORK/public-$sib" || true
  [ -s "$WORK/public-$sib" ] || continue
  sv=$(ver_of "$WORK/public-$sib")
  [ "$sv" = "$public_ver" ] || { log "LANE-CHECK FAIL public lane metadata disagrees: $sib=$sv vs latest.yml=$public_ver"; exit 1; }
done

fetch "$CHANNEL" "$WORK/channel.json" || true
channel_ver=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["version"])' "$WORK/channel.json" 2>/dev/null || true)
[ -n "$channel_ver" ] || { log "LANE-CHECK FAIL channel.json unreadable ($CHANNEL)"; exit 1; }

fetch "$TAILNET_LANE" "$WORK/tailnet.yml" || true
relay_ver=$(ver_of "$WORK/tailnet.yml")
# same cross-platform rule on the fallback lane
TAILNET_BASE="${TAILNET_LANE%/*}"
for sib in latest-mac.yml latest-linux.yml; do
  fetch "$TAILNET_BASE/$sib" "$WORK/tailnet-$sib" || true
  [ -s "$WORK/tailnet-$sib" ] || continue
  sv=$(ver_of "$WORK/tailnet-$sib")
  [ "$sv" = "$relay_ver" ] || { log "LANE-CHECK FAIL tailnet lane metadata disagrees: $sib=$sv vs latest.yml=$relay_ver"; exit 1; }
done
[ -n "$relay_ver" ] || { log "LANE-CHECK FAIL tailnet fallback lane unreadable ($TAILNET_LANE)"; exit 1; }

case "$public_ver$channel_ver$relay_ver" in
  *-*) log "LANE-CHECK FAIL pre-release version on a lane (public=$public_ver channel=$channel_ver tailnet=$relay_ver) — formal releases only"; exit 1 ;;
esac

# public lane and channel.json are written by the same publish run: they must match.
if [ "$public_ver" != "$channel_ver" ]; then
  log "LANE-CHECK FAIL public=$public_ver channel=$channel_ver — the lane and its release marker disagree (half-finished publish? see desktop-lane-sync.log)"
  exit 1
fi

# The tailnet fallback may run AHEAD of the public lane (a release that reached
# the internal lane before the public promotion); it must never fall BEHIND, or
# fallback clients get stranded on an older build than public ones.
oldest=$(printf '%s\n%s\n' "$public_ver" "$relay_ver" | sort -V | head -1)
if [ "$oldest" != "$public_ver" ]; then
  log "LANE-CHECK FAIL public=$public_ver channel=$channel_ver tailnet=$relay_ver — tailnet fallback is BEHIND the public lane"
  exit 1
fi
if [ "$relay_ver" != "$public_ver" ]; then
  log "LANE-CHECK OK public=$public_ver channel=$channel_ver tailnet=$relay_ver (fallback ahead — promote publicly at the next release)"
  exit 0
fi
log "LANE-CHECK OK public=$public_ver channel=$channel_ver tailnet=$relay_ver"
exit 0
