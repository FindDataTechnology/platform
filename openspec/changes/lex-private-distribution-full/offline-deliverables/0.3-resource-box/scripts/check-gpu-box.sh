#!/usr/bin/env bash
# GPU 环境与 Box 可达性探测（task 0.3 的记录工具）。
#
# 用法:
#   ./check-gpu-box.sh [--box-host HOST] [--box-port PORT] [--box-user USER] [--output FILE]
#
# 状态口径（不把「没装」当成「不达标」，也不把「没测」当成「通过」）：
#   PASS    — 命令可用且达标
#   FAIL    — 命令可用但不达标
#   BLOCKED — 缺工具/缺参数，未测
#   SKIP    — 未配置 Box，主动跳过
# 退出码: 0=READY（全部 PASS） 1=有 FAIL  2=有 BLOCKED/SKIP（未就绪）
set -uo pipefail

BOX_HOST=""
BOX_PORT="22"
BOX_USER="ubuntu"
OUTPUT_FILE="notes/0.3-resource-and-box-check.md"
PYTHON="${PYTHON:-python3}"
DISK_PATH="${DISK_PATH:-/workspace}"

while [[ $# -gt 0 ]]; do
    case "$1" in
        --box-host) BOX_HOST="${2:-}"; shift 2 ;;
        --box-port) BOX_PORT="${2:-}"; shift 2 ;;
        --box-user) BOX_USER="${2:-}"; shift 2 ;;
        --output) OUTPUT_FILE="${2:-}"; shift 2 ;;
        *) echo "Unknown option: $1" >&2; exit 1 ;;
    esac
done

ROWS=""
record() { # id|name|status|detail
    ROWS="${ROWS}$1|$2|$3|$4
"
}
count_status() {
    printf '%s' "${ROWS}" | awk -F'|' -v want="$1" '$3==want{c++} END{print c+0}'
}

# ---------- GPU ----------
GPU_NAME="未采集"
GPU_MEM_MIB=""
GPU_COUNT=""
DRIVER=""

if command -v nvidia-smi >/dev/null 2>&1 && nvidia-smi >/dev/null 2>&1; then
    GPU_NAME="$(nvidia-smi --query-gpu=name --format=csv,noheader 2>/dev/null | head -1)"
    GPU_COUNT="$(nvidia-smi --query-gpu=index --format=csv,noheader 2>/dev/null | wc -l | tr -d ' ')"
    DRIVER="$(nvidia-smi --query-gpu=driver_version --format=csv,noheader 2>/dev/null | head -1)"
    GPU_MEM_MIB="$(nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null | head -1 | tr -d ' ')"
    record "GPU-01" "nvidia-smi 可用" "PASS" "${GPU_NAME} × ${GPU_COUNT}"
else
    record "GPU-01" "nvidia-smi 可用" "BLOCKED" "nvidia-smi 不可用（本机无 GPU 或驱动未装）"
fi

if [[ -n "${GPU_MEM_MIB}" && "${GPU_MEM_MIB}" =~ ^[0-9]+$ ]]; then
    if [[ "${GPU_MEM_MIB}" -ge 81920 ]]; then
        record "GPU-02" "单卡显存 ≥ 80GB" "PASS" "${GPU_MEM_MIB} MiB"
    else
        record "GPU-02" "单卡显存 ≥ 80GB" "FAIL" "${GPU_MEM_MIB} MiB < 81920 MiB"
    fi
else
    record "GPU-02" "单卡显存 ≥ 80GB" "BLOCKED" "读不到 memory.total"
fi

CUDA_VER=""
if command -v nvcc >/dev/null 2>&1; then
    CUDA_VER="$(nvcc --version 2>/dev/null | sed -n 's/.*release \([0-9][0-9.]*\).*/\1/p' | head -1)"
fi
if [[ -z "${CUDA_VER}" ]]; then
    record "GPU-03" "CUDA ≥ 12.1" "BLOCKED" "nvcc 不可用"
elif [[ "${CUDA_VER%%.*}" -ge 12 ]]; then
    record "GPU-03" "CUDA ≥ 12.1" "PASS" "${CUDA_VER}"
else
    record "GPU-03" "CUDA ≥ 12.1" "FAIL" "${CUDA_VER}"
fi

TORCH_OUT=""
if command -v "${PYTHON}" >/dev/null 2>&1; then
    TORCH_OUT="$("${PYTHON}" -c 'import torch; ok=torch.cuda.is_available(); print(ok, torch.cuda.get_device_properties(0).total_memory if ok else 0)' 2>/dev/null)"
fi
if [[ -z "${TORCH_OUT}" ]]; then
    record "GPU-04" "PyTorch CUDA ≥ 80GB" "BLOCKED" "${PYTHON} 无 torch 或无 CUDA 设备"
else
    read -r torch_ok torch_mem <<< "${TORCH_OUT}"
    if [[ "${torch_ok}" != "True" ]]; then
        record "GPU-04" "PyTorch CUDA ≥ 80GB" "FAIL" "torch.cuda.is_available()=False"
    elif [[ "${torch_mem:-0}" -ge 85899345920 ]]; then
        record "GPU-04" "PyTorch CUDA ≥ 80GB" "PASS" "${torch_mem} B"
    else
        record "GPU-04" "PyTorch CUDA ≥ 80GB" "FAIL" "${torch_mem} B < 80 GiB"
    fi
fi

if [[ ! -d "${DISK_PATH}" ]]; then
    DISK_PATH="/"
fi
AVAIL_KB="$(df -Pk "${DISK_PATH}" 2>/dev/null | awk 'NR==2{print $4}')"
if [[ -z "${AVAIL_KB}" ]]; then
    record "GPU-05" "磁盘 ≥ 500GB" "BLOCKED" "df 读不到 ${DISK_PATH}"
elif [[ "${AVAIL_KB}" -ge 524288000 ]]; then
    record "GPU-05" "磁盘 ≥ 500GB" "PASS" "$((AVAIL_KB / 1024 / 1024)) GiB @ ${DISK_PATH}"
else
    record "GPU-05" "磁盘 ≥ 500GB" "FAIL" "$((AVAIL_KB / 1024 / 1024)) GiB @ ${DISK_PATH}"
fi

# ---------- Box ----------
if [[ -z "${BOX_HOST}" ]]; then
    record "BOX-00" "Box 可达性" "SKIP" "未配置 --box-host，本轮不测 Box"
else
    if ! command -v nc >/dev/null 2>&1; then
        record "BOX-01" "SSH 端口" "BLOCKED" "nc 不可用"
    elif nc -z -w 5 "${BOX_HOST}" "${BOX_PORT}" >/dev/null 2>&1; then
        record "BOX-01" "SSH 端口" "PASS" "${BOX_HOST}:${BOX_PORT}"
    else
        record "BOX-01" "SSH 端口" "FAIL" "${BOX_HOST}:${BOX_PORT} 不可达"
    fi

    if ! command -v ssh >/dev/null 2>&1; then
        record "BOX-02" "SSH 认证" "BLOCKED" "ssh 不可用"
    elif ssh -o BatchMode=yes -o ConnectTimeout=10 -p "${BOX_PORT}" "${BOX_USER}@${BOX_HOST}" "echo OK" 2>/dev/null | grep -q OK; then
        record "BOX-02" "SSH 认证" "PASS" "${BOX_USER}@${BOX_HOST}"
    else
        record "BOX-02" "SSH 认证" "FAIL" "BatchMode 登录失败"
    fi

    if ssh -o BatchMode=yes -o ConnectTimeout=10 -p "${BOX_PORT}" "${BOX_USER}@${BOX_HOST}" \
        "test -w /data/models && echo WRITABLE" 2>/dev/null | grep -q WRITABLE; then
        record "BOX-03" "目标目录可写" "PASS" "/data/models"
    else
        record "BOX-03" "目标目录可写" "FAIL" "/data/models 不可写或不可达"
    fi
fi

PASS_N="$(count_status PASS)"
FAIL_N="$(count_status FAIL)"
BLOCKED_N="$(count_status BLOCKED)"
SKIP_N="$(count_status SKIP)"
if [[ "${FAIL_N}" -gt 0 ]]; then
    VERDICT="FAIL"; EXIT_CODE=1
elif [[ "${BLOCKED_N}" -gt 0 || "${SKIP_N}" -gt 0 ]]; then
    VERDICT="BLOCKED"; EXIT_CODE=2
else
    VERDICT="READY"; EXIT_CODE=0
fi

mkdir -p "$(dirname "${OUTPUT_FILE}")"
{
    echo "# 0.3 量化资源与 Box 可达性检查记录（自动生成）"
    echo ""
    echo "**记录时间**: $(date -u +"%Y-%m-%d %H:%M:%S UTC")"
    echo "**记录脚本**: check-gpu-box.sh"
    echo "**判定**: ${VERDICT}（PASS=${PASS_N} FAIL=${FAIL_N} BLOCKED=${BLOCKED_N} SKIP=${SKIP_N}）"
    echo ""
    echo "| 编号 | 检查项 | 状态 | 详情 |"
    echo "|---|---|---|---|"
    printf '%s' "${ROWS}" | while IFS='|' read -r id name status detail; do
        [[ -n "${id}" ]] && echo "| ${id} | ${name} | ${status} | ${detail} |"
    done
    echo ""
    echo "<!-- gpu-box-verdict: {\"verdict\": \"${VERDICT}\", \"pass\": ${PASS_N}, \"fail\": ${FAIL_N}, \"blocked\": ${BLOCKED_N}, \"skip\": ${SKIP_N}} -->"
} > "${OUTPUT_FILE}"

echo "[check-gpu-box] ${VERDICT}: PASS=${PASS_N} FAIL=${FAIL_N} BLOCKED=${BLOCKED_N} SKIP=${SKIP_N}"
echo "[check-gpu-box] 记录: ${OUTPUT_FILE}"
exit "${EXIT_CODE}"
