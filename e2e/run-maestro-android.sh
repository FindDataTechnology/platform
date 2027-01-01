#!/usr/bin/env bash
# Run one Maestro flow on the Android emulator while recording a walkthrough
# video from the emulator host (`adb emu screenrecord`) rather than Maestro's
# in-guest Android recorder.
#
# Why: on the headless API 30 CI emulator the device-side `screenrecord`
# binary has a hard crash window (observed in run 52392494062: the zhiyu flow
# passed every functional step, then `stopRecording` hit a segmentation fault
# and Maestro marked the whole flow failed). The Maestro YAML therefore guards
# `startRecording` / `stopRecording` with `when: platform: iOS`; Android uses
# this wrapper so a recorder hiccup can never fail a functional flow and every
# flow still produces <flow>-walkthrough.mp4 under its evidence run dir.
#
# Usage: run-maestro-android.sh <test-output-dir> <maestro test args...>
# The flow name is derived from the trailing .maestro/<flow>.yaml argument.
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "usage: run-maestro-android.sh <test-output-dir> <maestro args...>" >&2
  exit 2
fi

out_dir="$1"
shift

yaml=""
for arg in "$@"; do
  case "$arg" in
    *.yaml) yaml="$arg" ;;
  esac
done
if [ -z "$yaml" ]; then
  echo "[walkthrough] no .yaml flow argument found" >&2
  exit 2
fi
flow="$(basename "$yaml" .yaml)"
raw="/tmp/android-${flow}-walkthrough.webm"
mp4="/tmp/android-${flow}-walkthrough.mp4"
rec_log="/tmp/android-${flow}-walkthrough.log"
rm -f "$raw" "$mp4"

# A hung Maestro/emulator must fail the flow (and run the caller's evidence
# collection) instead of burning the whole job until timeout-minutes cancels
# it: run 53044988829 sat 33 minutes inside charts with no output after
# "Selected device" and the job was cancelled before charts-fail.png/logcat
# could be collected. Bound every external call; the Maestro flow budget is
# generous enough for four 180s waits plus walking steps.
TIMEOUT_BIN="$(command -v timeout || command -v gtimeout || true)"
run_bounded() {
  local secs="$1"
  shift
  if [ -n "$TIMEOUT_BIN" ]; then
    "$TIMEOUT_BIN" --kill-after=15 "$secs" "$@"
  else
    "$@"
  fi
}
MAESTRO_FLOW_TIMEOUT="${MAESTRO_FLOW_TIMEOUT:-600}"

if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "[walkthrough] ffmpeg is required to convert emulator webm recordings to mp4" >&2
  exit 1
fi

# Clear any stale console recorder state from a previous flow, then start.
run_bounded 20 adb emu screenrecord stop >/dev/null 2>&1 || true
if ! run_bounded 30 adb emu screenrecord start --time-limit 180 "$raw" >"$rec_log" 2>&1; then
  echo "[walkthrough] failed to start emulator host screen recording for $flow" >&2
  cat "$rec_log" >&2 || true
  exit 1
fi
echo "[walkthrough] recording $flow via emulator host -> $raw"

rc=0
run_bounded "$MAESTRO_FLOW_TIMEOUT" "$HOME/.maestro/bin/maestro" test --test-output-dir "$out_dir" "$@" || rc=$?
if [ "$rc" -eq 124 ] || [ "$rc" -eq 137 ]; then
  echo "[walkthrough] maestro flow $flow exceeded ${MAESTRO_FLOW_TIMEOUT}s (exit $rc) — treating as failure and stopping the recorder" >&2
fi

# Always stop the recorder; if the flow itself failed, keep the original exit
# code and let the caller collect its failure artifacts.
run_bounded 20 adb emu screenrecord stop >/dev/null 2>&1 || true
for _ in $(seq 1 40); do
  [ -s "$raw" ] && break
  sleep 0.25
done

if [ "$rc" -ne 0 ]; then
  exit "$rc"
fi

if [ ! -s "$raw" ]; then
  echo "[walkthrough] emulator host recorder produced no video for $flow" >&2
  exit 1
fi

ffmpeg -y -loglevel error -i "$raw" \
  -c:v libx264 -preset veryfast -crf 28 -pix_fmt yuv420p -an -movflags +faststart \
  "$mp4"

shot_dir="$(find "$out_dir" -type d -name takeScreenshot | head -n 1 || true)"
if [ -z "$shot_dir" ]; then
  echo "[walkthrough] no takeScreenshot directory found under $out_dir for $flow" >&2
  exit 1
fi
run_dir="$(dirname "$shot_dir")"
mkdir -p "$run_dir/startRecording"
mv "$mp4" "$run_dir/startRecording/${flow}-walkthrough.mp4"
echo "[walkthrough] $flow -> $run_dir/startRecording/${flow}-walkthrough.mp4"
