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

# 6) CUDA 12.0 < 12.1：FAIL（旧口径只看主版本，记成 PASS）
STUB6="${TMP}/stub6"; cp -R "${STUB}" "${STUB6}"
cat > "${STUB6}/nvcc" <<'EOF'
#!/usr/bin/env bash
echo "Cuda compilation tools, release 12.0, V12.0.140"
EOF
chmod +x "${STUB6}/nvcc"
PATH="${STUB6}:/usr/bin:/bin:/usr/sbin:/sbin" PYTHON="${STUB6}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok \
    bash "${SCRIPT}" --output "${TMP}/r6.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 1 ]] && grep -q '| GPU-03 | CUDA ≥ 12.1 | FAIL |' "${TMP}/r6.md"
check "CUDA 12.0 is FAIL (needs >= 12.1)" $?

# 7) Box 可达但本机无 ssh：BOX-03 是 BLOCKED(环境)，不是 FAIL(目标)
STUB7="${TMP}/stub7"; cp -R "${STUB}" "${STUB7}"; rm -f "${STUB7}/ssh"
PATH="${STUB7}:/bin" PYTHON="${STUB7}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok FAKE_NC=0 \
    /bin/bash "${SCRIPT}" --box-host 10.0.0.9 --output "${TMP}/r7.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 2 ]] && grep -q '| BOX-03 | 目标目录可写 | BLOCKED |' "${TMP}/r7.md"
check "missing ssh is BLOCKED (env), not FAIL" $?

# 8) 最小 PATH 无 awk：CUDA/disk 不得凭缺工具给出错误判定
# count_status 已修；CUDA-03 与磁盘-05 旧口径仍用 awk，无 awk 时
# 12.1 被判 FAIL、磁盘被判 BLOCKED（实测）。
NOAWK="${TMP}/noawk"; mkdir -p "${NOAWK}"
for tool in sed head cut sort tr wc cat grep date df bash mkdir dirname; do
    src="$(command -v "${tool}" 2>/dev/null || true)"
    [[ -n "${src}" && -x "${src}" ]] && ln -sf "${src}" "${NOAWK}/${tool}"
done
cp "${STUB}"/nvidia-smi "${STUB}"/nvcc "${STUB}"/python3 "${STUB}"/nc "${STUB}"/ssh "${NOAWK}/"
# 用 stub df（600GB）替换系统 df 符号链接：直接 cp 到符号链接会试图改写 /bin/df
rm -f "${NOAWK}/df"
cp "${STUB}/df" "${NOAWK}/df"
ln -sf /bin/bash "${NOAWK}/bash"
chmod +x "${NOAWK}"/*
PATH="${NOAWK}" PYTHON="${NOAWK}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok FAKE_NC=0 \
    bash "${SCRIPT}" --box-host 10.0.0.9 --output "${TMP}/r8.md" >/dev/null 2>&1
rc=$?
[[ ${rc} -eq 0 ]] \
    && grep -q '| GPU-03 | CUDA ≥ 12.1 | PASS |' "${TMP}/r8.md" \
    && grep -q '| GPU-05 | 磁盘 ≥ 500GB | PASS |' "${TMP}/r8.md"
check "no awk still judges CUDA/disk correctly" $?

# 9) 记录写不出（--output 是目录）不得打「记录: <path>」成功行、也不得把
#    退出码伪装成检查判定：旧口径只出一行 bash IO 错误，仍打印 `记录: /tmp/...`，
#    exit 1 与「检查项 FAIL」同码（实测：写不出仍 exit 1）。写失败是环境问题：
#    具名 BLOCKED_ENV exit 2，且不冒充记录已落盘。
mkdir -p "${TMP}/out-is-dir"
out="$(PATH="${STUB}:/usr/bin:/bin:/usr/sbin:/sbin" PYTHON="${STUB}/python3" \
    FAKE_VRAM=81920 FAKE_TORCH=ok FAKE_NC=0 \
    bash "${SCRIPT}" --box-host 10.0.0.9 --output "${TMP}/out-is-dir" 2>&1)"; rc=$?
[[ ${rc} -eq 2 ]] && grep -q "记录写入失败" <<<"${out}" \
    && ! grep -q "^\[check-gpu-box\] 记录: " <<<"${out}"
check "unwritable --output is named BLOCKED_ENV, not a fake record" $?

# 10) 选项缺值：旧口径 `${2:-}` 后直接 `shift 2`，只剩一个参数时 shift 失败原地死循环
#     （`timeout 2 ... --output` rc=124，实测，round 30）。缺值应立刻按用法错误 exit 2。
missing_ok=0
for opt in --output --box-host --box-port --box-user; do
    out="$(bash "${SCRIPT}" "${opt}" 2>&1)"; rc=$?
    if [[ ${rc} -ne 2 ]] || ! grep -q "Missing value for ${opt}" <<<"${out}"; then
        missing_ok=1
    fi
done
check "missing option values exit 2 as usage errors instead of hanging" ${missing_ok}

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
