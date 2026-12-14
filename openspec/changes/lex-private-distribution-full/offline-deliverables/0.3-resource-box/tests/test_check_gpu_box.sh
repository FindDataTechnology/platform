#!/usr/bin/env bash
# 0.3 探测脚本回归：READY / FAIL / BLOCKED 三态，以及 --box-port 引用回归。
# 跑法: bash offline-deliverables/0.3-resource-box/tests/test_check_gpu_box.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BOX_DIR="$(cd "${HERE}/.." && pwd)"
SCRIPT="${BOX_DIR}/scripts/check-gpu-box.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

pass=0
fail=0
check() {
    if [[ "$2" -eq 0 ]]; then pass=$((pass + 1)); printf 'ok   %s\n' "$1"
    else fail=$((fail + 1)); printf 'FAIL %s\n' "$1"; fi
}

make_stubs() { # $1 目录
    mkdir -p "$1"
    cat > "$1/nvidia-smi" <<'EOF'
#!/usr/bin/env bash
if [[ "${1:-}" == "--query-gpu=name" ]]; then echo "Fake A100"; exit 0; fi
if [[ "${1:-}" == "--query-gpu=memory.total" ]]; then echo "${FAKE_VRAM:-81920}"; exit 0; fi
if [[ "${1:-}" == "--query-gpu=index" ]]; then echo 0; exit 0; fi
if [[ "${1:-}" == "--query-gpu=driver_version" ]]; then echo "535.104"; exit 0; fi
exit 0
EOF
    cat > "$1/nvcc" <<'EOF'
#!/usr/bin/env bash
echo "Cuda compilation tools, release 12.1, V12.1.105"
EOF
    cat > "$1/python3" <<'EOF'
#!/usr/bin/env bash
case "${FAKE_TORCH:-ok}" in
  ok) echo "True 85899345920" ;;
  nogpu) echo "False 0" ;;
  *) exit 1 ;;
esac
EOF
    cat > "$1/nc" <<'EOF'
#!/usr/bin/env bash
echo "$@" >> "${NC_LOG:-/dev/null}"
exit "${FAKE_NC:-0}"
EOF
    cat > "$1/ssh" <<'EOF'
#!/usr/bin/env bash
echo "$@" >> "${SSH_LOG:-/dev/null}"
for arg in "$@"; do
  case "$arg" in
    *WRITABLE*) echo WRITABLE; exit 0 ;;
    *"echo OK"*) echo OK; exit 0 ;;
  esac
done
exit 0
EOF
    cat > "$1/df" <<'EOF'
#!/usr/bin/env bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted"
echo "/dev/fake 1000000000 400000000 600000000 40% /"
EOF
    chmod +x "$1"/nvidia-smi "$1"/nvcc "$1"/python3 "$1"/nc "$1"/ssh "$1"/df
}

export SSH_LOG="${TMP}/ssh.log"
export NC_LOG="${TMP}/nc.log"
STUB="${TMP}/stub"
make_stubs "${STUB}"

# 1) 全绿：READY exit 0，端口正确传入 ssh（回归 ${BOX_PORT}} 拼写 bug）
PATH="${STUB}:/usr/bin:/bin:/usr/sbin:/sbin" PYTHON="${STUB}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok FAKE_NC=0 \
    bash "${SCRIPT}" --box-host 10.0.0.9 --box-port 2222 --box-user ubuntu --output "${TMP}/r1.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 0 ]] && grep -q '\*\*判定\*\*: READY' "${TMP}/r1.md"
check "all green exits 0 and writes READY" $?
grep -q -- "-p 2222" "${SSH_LOG}" && ! grep -q "2222}" "${SSH_LOG}"
check "box port is passed as -p 2222 (no stray brace)" $?

# 2) 显存 40GB：FAIL exit 1
PATH="${STUB}:/usr/bin:/bin:/usr/sbin:/sbin" PYTHON="${STUB}/python3" \
    FAKE_VRAM=40960 FAKE_TORCH=ok FAKE_NC=0 \
    bash "${SCRIPT}" --box-host 10.0.0.9 --output "${TMP}/r2.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 1 ]] && grep -q '| GPU-02 | 单卡显存 ≥ 80GB | FAIL |' "${TMP}/r2.md"
check "40GB VRAM is FAIL exit 1" $?

# 3) 无 GPU 工具：BLOCKED exit 2（df 用 stub，避免本机真实磁盘容量把结论拉成 FAIL）
STUB2="${TMP}/stub2"; mkdir -p "${STUB2}"
cp "${STUB}/df" "${STUB2}/df"
PATH="${STUB2}:/usr/bin:/bin" PYTHON="${STUB2}/missing-python" \
    bash "${SCRIPT}" --output "${TMP}/r3.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 2 ]] && grep -q 'nvidia-smi 不可用' "${TMP}/r3.md"
check "no nvidia-smi is BLOCKED exit 2" $?

# 4) Box 端口不通：FAIL exit 1
PATH="${STUB}:/usr/bin:/bin:/usr/sbin:/sbin" PYTHON="${STUB}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok FAKE_NC=1 \
    bash "${SCRIPT}" --box-host 10.0.0.9 --output "${TMP}/r4.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 1 ]] && grep -q '| BOX-01 | SSH 端口 | FAIL |' "${TMP}/r4.md"
check "unreachable box port is FAIL exit 1" $?

# 5) 未配置 Box：SKIP → BLOCKED exit 2
PATH="${STUB}:/usr/bin:/bin:/usr/sbin:/sbin" PYTHON="${STUB}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok \
    bash "${SCRIPT}" --output "${TMP}/r5.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 2 ]] && grep -q '| BOX-00 | Box 可达性 | SKIP |' "${TMP}/r5.md"
check "missing box args is SKIP/BLOCKED exit 2" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
