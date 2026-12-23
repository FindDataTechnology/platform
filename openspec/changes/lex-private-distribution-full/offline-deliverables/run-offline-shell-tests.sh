#!/usr/bin/env bash
# 复跑本 change 的 shell 级回归（0.3 探测脚本 / 5.1 离线包与冒烟静态项）。
# 用法: bash offline-deliverables/run-offline-shell-tests.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SUITES=(
  "0.3-resource-box/tests/test_check_gpu_box.sh"
  "3.1-fullstack-bundle/tests/test_build_bundle.sh"
  "3.1-fullstack-bundle/tests/test_ci_guards.sh"
  "3.1-fullstack-bundle/tests/test_prepare_secrets.sh"
  "3.2-upgrade-drill/tests/test_upgrade_drill.sh"
  "5.1-offline-smoke/tests/test_offline_package.sh"
  "tests/test_suite_coverage.sh"
)

failed=0
total=0
for suite in "${SUITES[@]}"; do
  output="$(bash "${HERE}/${suite}" 2>&1)"
  code=$?
  summary="$(printf '%s\n' "${output}" | grep -E '^shell_assertions=' || true)"
  count="$(printf '%s' "${summary}" | sed -n 's/^shell_assertions=\([0-9]*\).*/\1/p')"
  total=$((total + ${count:-0}))
  if [[ ${code} -ne 0 ]]; then
    failed=$((failed + 1))
    printf 'FAIL  %-58s %s\n' "${suite}" "${summary:-assertions=unknown}"
    printf '%s\n' "${output}" | tail -20
  elif [[ -z "${count}" || ${count} -eq 0 ]]; then
    # exit 0 with no `shell_assertions=N` line is not evidence: a suite that
    # stops emitting the summary (or asserts nothing) must red the rail.
    failed=$((failed + 1))
    printf 'FAIL  %-58s no shell_assertions= line (exit 0 is not evidence)\n' "${suite}"
  else
    printf 'PASS  %-58s %s\n' "${suite}" "${summary}"
  fi
done

echo "----"
echo "shell_suites=${#SUITES[@]} failed=${failed} assertions=${total}"
[[ ${failed} -eq 0 ]]
