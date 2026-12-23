#!/usr/bin/env bash
# 3.1 构建器端到端回归：产出的 bundle-manifest.json 必须能过自家 validate-manifest.py。
#
# 旧口径 build-bundle.sh 把 data_packages.reference 写成 included=false / components=[]，
# 而 schema 与 validate-manifest.py 都要求 reference.included const:true —— 构建到
# 「生成即不可校验」的 manifest：真构建机每跑必红在自家校验那一行（实测 EXIT=1）。
# 另一侧：没有任何引用数据时不得产出半成品，应具名 BLOCKED_ENV(2)。
#
# 跑法: bash offline-deliverables/3.1-fullstack-bundle/tests/test_build_bundle.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$(cd "${HERE}/.." && pwd)"
BUILD="${BUNDLE_DIR}/scripts/build-bundle.sh"
VALIDATE="${BUNDLE_DIR}/scripts/validate-manifest.py"

TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

pass=0
fail=0
check() { # $1 描述 $2 条件(0=通过)
    if [[ "$2" -eq 0 ]]; then
        pass=$((pass + 1)); printf 'ok   %s\n' "$1"
    else
        fail=$((fail + 1)); printf 'FAIL %s\n' "$1"
    fi
}

# 假 docker / crane：构建器只做前置探测与镜像名解析，产物链路不许真拉镜像。
mkdir -p "${TMP}/bin"
printf '#!/bin/bash\nif [[ "$1" == "info" ]]; then exit 0; fi\nexit 0\n' > "${TMP}/bin/docker"
printf '#!/bin/bash\nexit 0\n' > "${TMP}/bin/crane"
chmod +x "${TMP}/bin/docker" "${TMP}/bin/crane"

# 给 kit 做一份可写副本：build-bundle.sh 会往 ${ROOT_DIR}/dist 写产物，不能污染工作树。
cp -R "${BUNDLE_DIR}" "${TMP}/kit"
# 之后的构建必须跑副本：真 kit 的 build-bundle.sh 会往自己 ROOT_DIR/dist 写产物。
BUILD="${TMP}/kit/scripts/build-bundle.sh"
VALIDATE="${TMP}/kit/scripts/validate-manifest.py"
python3 - "${TMP}/kit" <<'PYEOF'
import re, sys
from pathlib import Path
root = Path(sys.argv[1])
template = (root / "env.bundle.template").read_text(encoding="utf-8")
filled = re.sub(r"^([A-Z0-9_]+_DIGEST)=$", lambda m: m.group(1) + "=sha256:" + "a" * 64, template, flags=re.M)
(root / "bundle-build.env").write_text(filled, encoding="utf-8")
PYEOF

# 1) 齐全的引用数据包：构建成功，manifest 必须过自家校验器
DATA="${TMP}/data"
mkdir -p "${DATA}/reference/law_db" "${DATA}/reference/law_catalog"
printf '{"law_db":"x"}\n' > "${DATA}/reference/law_db/sha256-manifest.json"
printf '{"law_catalog":"x"}\n' > "${DATA}/reference/law_catalog/sha256-manifest.json"
printf '{"id":"L1","text":"第一条"}\n' > "${DATA}/reference/law_db/laws.jsonl"
printf '{"files":{"law_db/laws.jsonl":"deadbeef"}}\n' > "${DATA}/reference/sha256-manifest.json"
(
  cd "${TMP}/kit"
  PATH="${TMP}/bin:${PATH}" BUNDLE_DATA_DIR="${DATA}" \
      bash "${BUILD}" 1.0.0-lex.1 >"${TMP}/build-good.log" 2>&1
); rc_good=$?
manifest="${TMP}/kit/dist/bundle-1.0.0-lex.1/bundle-manifest.json"
if [[ ${rc_good} -eq 0 && -f "${manifest}" ]] \
   && python3 "${VALIDATE}" "${manifest}" >/dev/null 2>&1; then
    check "build produces a manifest that passes its own validator" 0
else
    check "build produces a manifest that passes its own validator" 1
    printf '%s\n' "--- build log tail ---"; tail -12 "${TMP}/build-good.log"
fi

# 2) 产出的 reference 声明必须与实物一致：included=true，组件闭集内且至少一个随包
python3 - "${manifest}" <<'PYEOF'
import json, sys
from pathlib import Path
m = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
ref = m["data_packages"]["reference"]
assert ref["included"] is True, ref
assert sorted(ref["components"]) == ["law_catalog", "law_db"], ref
assert ref["sha256_manifest"] == "data/reference/sha256-manifest.json", ref
PYEOF
check "manifest declares the real reference package inventory" $?

# 3) 清单里声明的路径必须真实随包（只写路径不拷文件 = 验机上的悬空引用）
bundle="${TMP}/kit/dist/bundle-1.0.0-lex.1"
[[ -f "${bundle}/data/reference/sha256-manifest.json" \
   && -f "${bundle}/data/reference/law_db/laws.jsonl" ]]
check "declared reference manifest is actually packaged" $?

# 4) 没有引用数据包：不产出半成品，具名 BLOCKED_ENV exit 2
(
  cd "${TMP}/kit"
  rm -rf dist
  PATH="${TMP}/bin:${PATH}" BUNDLE_DATA_DIR="${TMP}/no-such-data" \
      bash "${BUILD}" 1.0.0-lex.2 >"${TMP}/build-empty.log" 2>&1
); rc_empty=$?
[[ ${rc_empty} -eq 2 ]] \
    && grep -q "BLOCKED_ENV" "${TMP}/build-empty.log" \
    && grep -q "sha256-manifest.json" "${TMP}/build-empty.log" \
    && [[ ! -f "${TMP}/kit/dist/bundle-1.0.0-lex.2/bundle-manifest.json" ]]
check "missing reference data is named BLOCKED_ENV, not a half-built manifest" $?

# 5) 有清单但没有任何已知组件目录：同样 BLOCKED_ENV，不拿空 components 过 schema
mkdir -p "${TMP}/data-empty-ref/reference"
printf '{}\n' > "${TMP}/data-empty-ref/reference/sha256-manifest.json"
(
  cd "${TMP}/kit"
  rm -rf dist
  PATH="${TMP}/bin:${PATH}" BUNDLE_DATA_DIR="${TMP}/data-empty-ref" \
      bash "${BUILD}" 1.0.0-lex.3 >"${TMP}/build-nocomp.log" 2>&1
); rc_nocomp=$?
[[ ${rc_nocomp} -eq 2 ]] && grep -q "没有任何已知组件" "${TMP}/build-nocomp.log"
check "reference manifest without known components is BLOCKED_ENV" $?

# 6) wenshu 随包但缺法务审核记录：included=true 必须有审核记录，构建期就挡
mkdir -p "${TMP}/data-wenshu/reference/law_db" "${TMP}/data-wenshu/wenshu"
printf '{}\n' > "${TMP}/data-wenshu/reference/sha256-manifest.json"
printf '{}\n' > "${TMP}/data-wenshu/reference/law_db/x.json"
printf '{}\n' > "${TMP}/data-wenshu/wenshu/sha256-manifest.json"
(
  cd "${TMP}/kit"
  rm -rf dist
  PATH="${TMP}/bin:${PATH}" BUNDLE_DATA_DIR="${TMP}/data-wenshu" \
      bash "${BUILD}" 1.0.0-lex.4 >"${TMP}/build-wenshu.log" 2>&1
); rc_wenshu=$?
[[ ${rc_wenshu} -eq 2 ]] && grep -q "法务审核记录" "${TMP}/build-wenshu.log"
check "wenshu without legal review record is BLOCKED_ENV" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
