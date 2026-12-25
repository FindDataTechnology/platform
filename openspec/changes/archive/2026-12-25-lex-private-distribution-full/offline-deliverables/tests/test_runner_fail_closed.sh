#!/usr/bin/env bash
# 两个 kit 跑批器必须 fail-closed：套件 exit 0 但没有收集到任何测试/断言，
# 不得被记成 PASS（旧口径 `ran:-unknown` / `summary:-assertions=unknown` 见过绿）。
# 跑法: bash offline-deliverables/tests/test_runner_fail_closed.sh
# 不进 SUITES（否则跑批器会递归调用自己）；由 CI workflow 单列一步调用。
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KIT="$(cd "${HERE}/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

pass=0
fail=0
check() { # $1 描述 $2 条件 0=通过
    if [[ "$2" -eq 0 ]]; then
        pass=$((pass + 1)); printf 'ok   %s\n' "$1"
    else
        fail=$((fail + 1)); printf 'FAIL %s\n' "$1"
    fi
}

# 跑批器按 "${HERE}/<相对路径>" 找套件；把跑批器整份拷到 TMP，
# 在同样的相对路径放假套件即可，不改一行跑批器。
# 其余套件缺失 → exit≠0 → FAIL 行，不影响本脚本按行名 grep。

# ── 单测跑批器：exit 0 但不打 'Ran N tests' 行（套件静默早退）必须红；单数 'Ran 1 test' 必须绿 ──
# 注：裸 unittest 在 0 测试时 exit 5，跑批器已按非 0 判红；这里钉的是「exit 0 且无线」这一路。
mkdir -p "${TMP}/unit/1.1-quantization/tests"
printf 'import sys\nsys.exit(0)\n' > "${TMP}/unit/1.1-quantization/tests/test_quantization_gate.py"
printf 'import unittest\nclass T(unittest.TestCase):\n    def test_one(self): pass\nunittest.main()\n' > "${TMP}/unit/1.1-quantization/tests/test_run_ab_eval.py"
cp "${KIT}/run-offline-tests.sh" "${TMP}/unit/run.sh"

out="$(bash "${TMP}/unit/run.sh" 2>&1)"; rc=$?
[[ ${rc} -ne 0 ]] && echo "${out}" | grep -qE 'FAIL .*test_quantization_gate\.py.*zero tests collected'
check "unit runner reds on silent-exit suite" $?
echo "${out}" | grep -qE 'PASS .*test_run_ab_eval\.py.*Ran 1 test'
check "unit runner accepts singular 'Ran 1 test'" $?

# ── shell 跑批器：exit 0 但不打 shell_assertions= 行必须红 ──
mkdir -p "${TMP}/shell/0.3-resource-box/tests" "${TMP}/shell/3.1-fullstack-bundle/tests"
printf 'exit 0\n' > "${TMP}/shell/0.3-resource-box/tests/test_check_gpu_box.sh"
printf 'echo shell_assertions=1 failed=0\nexit 0\n' > "${TMP}/shell/3.1-fullstack-bundle/tests/test_ci_guards.sh"
cp "${KIT}/run-offline-shell-tests.sh" "${TMP}/shell/run.sh"

out="$(bash "${TMP}/shell/run.sh" 2>&1)"; rc=$?
[[ ${rc} -ne 0 ]] && echo "${out}" | grep -qE 'FAIL .*test_check_gpu_box\.sh.*no shell_assertions= line'
check "shell runner reds on silent suite" $?
echo "${out}" | grep -qE 'PASS .*test_ci_guards\.sh.*shell_assertions=1'
check "shell runner accepts suite with assertions" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
