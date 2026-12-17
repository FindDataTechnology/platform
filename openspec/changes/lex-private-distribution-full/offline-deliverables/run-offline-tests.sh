#!/usr/bin/env bash
# 复跑本 change 全部离线单测（纯标准库，无网络、无 torch、无 docker）。
# 用法: bash offline-deliverables/run-offline-tests.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PYTHON="${PYTHON:-python3}"
SUITES=(
  "1.1-quantization/tests/test_quantization_gate.py"
  "1.1-quantization/tests/test_run_ab_eval.py"
  "2.1-embedding-local/tests/test_download_embedding_weights.py"
  "2.1-embedding-local/tests/test_embedding_local.py"
  "3.1-fullstack-bundle/tests/test_validate_manifest.py"
  "3.1-fullstack-bundle/tests/test_render_compose.py"
  "3.1-fullstack-bundle/tests/test_compose_topology.py"
  "3.2-upgrade-drill/tests/test_compare_audit.py"
  "3.2-upgrade-drill/tests/test_render_report.py"
  "4.1-convergence/tests/test_convergence_gate.py"
)

failed=0
total=0
for suite in "${SUITES[@]}"; do
  output="$("${PYTHON}" "${HERE}/${suite}" 2>&1)"
  code=$?
  ran="$(printf '%s\n' "${output}" | grep -E '^Ran [0-9]+ tests?' || true)"
  count="$(printf '%s' "${ran}" | grep -oE '[0-9]+' | head -1)"
  total=$((total + ${count:-0}))
  if [[ ${code} -ne 0 ]]; then
    failed=$((failed + 1))
    printf 'FAIL  %-64s %s\n' "${suite}" "${ran:-ran=unknown}"
    printf '%s\n' "${output}" | tail -25
  elif [[ -z "${count}" || ${count} -eq 0 ]]; then
    # exit 0 with nothing collected is not evidence: a suite that lost all its
    # tests (bad import path, renamed class) must red the rail, not pass it.
    failed=$((failed + 1))
    printf 'FAIL  %-64s zero tests collected (exit 0 is not evidence)\n' "${suite}"
  else
    printf 'PASS  %-64s %s\n' "${suite}" "${ran}"
  fi
done

echo "----"
echo "suites=${#SUITES[@]} failed=${failed} tests=${total}"
[[ ${failed} -eq 0 ]]
