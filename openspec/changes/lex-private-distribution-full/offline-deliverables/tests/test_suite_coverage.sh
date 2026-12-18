#!/usr/bin/env bash
# 套件必须在车道里：kit 下任何 tests/test_*.py|sh 都必须出现在对应跑批器的 SUITES
# 数组中，或在下方 EXEMPT 里具名豁免——否则新测试文件落地即静默不跑，跑批器仍打绿。
# （与仓级 scripts/test-unit-shard-coverage.mjs 同类闸；本 kit 的 Python/shell 套件不在那条车道。）
# 跑法: bash offline-deliverables/tests/test_suite_coverage.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
KIT="$(cd "${HERE}/.." && pwd)"

# 有意不进 SUITES：跑批器自身钉测会递归调用跑批器。
EXEMPT=("tests/test_runner_fail_closed.sh")

entries_of() { # 打印 runner 的 SUITES 条目（每行一条）
    sed -n '/^SUITES=(/,/^)/p' "$1" | sed -n 's/^[[:space:]]*"\(.*\)"[[:space:]]*$/\1/p'
}

exempt_of() {
    local e
    for e in "${EXEMPT[@]}"; do [[ "$e" == "$1" ]] && return 0; done
    return 1
}

pass=0
fail=0
check() { # $1 描述 $2 条件 0=通过
    if [[ "$2" -eq 0 ]]; then
        pass=$((pass + 1)); printf 'ok   %s\n' "$1"
    else
        fail=$((fail + 1)); printf 'FAIL %s\n' "$1"
    fi
}

covers() { # $1 runner 相对路径  $2 扩展名 py|sh
    local runner="${KIT}/$1" ext="$2" rel missing=0
    while IFS= read -r rel; do
        if entries_of "${runner}" | grep -qxF "${rel}"; then continue; fi
        exempt_of "${rel}" && continue
        printf 'missing from %s SUITES: %s\n' "$1" "${rel}" >&2
        missing=$((missing + 1))
    done < <(cd "${KIT}" && find . -name "test_*.${ext}" -type f | sed 's#^\./##' | sort)
    return $((missing > 0))
}

covers "run-offline-tests.sh" py
check "unit runner lists every test_*.py in the kit" $?
covers "run-offline-shell-tests.sh" sh
check "shell runner lists every test_*.sh in the kit (exempt: runner pin)" $?

# ── 红绿对照：假 kit 上插一个未登记套件必须红，换成已登记的必须绿 ──
# 自检跑本脚本的 TMP 副本；SUITE_COVERAGE_NO_SELF=1 截断递归。
if [[ "${SUITE_COVERAGE_NO_SELF:-0}" != "1" ]]; then
    TMP="$(mktemp -d)"
    trap 'rm -rf "${TMP}"' EXIT
    mkdir -p "${TMP}/kit/tests" "${TMP}/kit/1.1-quantization/tests"
    cp "${KIT}/run-offline-tests.sh" "${KIT}/run-offline-shell-tests.sh" "${TMP}/kit/"
    cp "${HERE}/test_suite_coverage.sh" "${TMP}/kit/tests/"

    printf 'import sys\nsys.exit(0)\n' > "${TMP}/kit/1.1-quantization/tests/test_stray.py"
    SUITE_COVERAGE_NO_SELF=1 bash "${TMP}/kit/tests/test_suite_coverage.sh" >/dev/null 2>&1
    [[ $? -ne 0 ]]
    check "pin reds on an unlisted test file" $?

    rm "${TMP}/kit/1.1-quantization/tests/test_stray.py"
    cp "${KIT}/1.1-quantization/tests/test_quantization_gate.py" "${TMP}/kit/1.1-quantization/tests/"
    SUITE_COVERAGE_NO_SELF=1 bash "${TMP}/kit/tests/test_suite_coverage.sh" >/dev/null 2>&1
    check "pin greens when every file is listed" $?
fi

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
