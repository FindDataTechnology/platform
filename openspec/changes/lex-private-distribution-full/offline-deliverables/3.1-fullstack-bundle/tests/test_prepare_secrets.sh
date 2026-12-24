#!/usr/bin/env bash
# 3.1 secret 落盘回归：必填校验、0600/0700、引号值、logto 自动生成、参数错误。
# 跑法: bash offline-deliverables/3.1-fullstack-bundle/tests/test_prepare_secrets.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$(cd "${HERE}/.." && pwd)"
SCRIPT="${BUNDLE_DIR}/scripts/prepare-secrets.sh"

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

cat > "${TMP}/good.env" <<'EOF'
PG_PASSWORD=s3cret-pg
MINIO_USER=lex-minio
MINIO_PASSWORD=minio-pass-1
GRAFANA_PASSWORD=graf-pass
LOGTO_APP_SECRET=logto-fixed-secret
EOF

# 1) happy path：5 个文件、0600、内容正确、logto 用给定值
out="$(bash "${SCRIPT}" "${TMP}/good.env" "${TMP}/secrets" 2>&1)"; rc=$?
[[ ${rc} -eq 0 ]] && echo "${out}" | grep -q "5 个 secret"
check "valid env writes 5 secrets (exit 0)" $?

count="$(find "${TMP}/secrets" -name '*.txt' -perm 600 2>/dev/null | wc -l | tr -d ' ')"
[[ "${count}" = "5" ]]
check "all secret files are mode 0600" $?

[[ "$(cat "${TMP}/secrets/pg_password.txt")" = "s3cret-pg" && \
   "$(cat "${TMP}/secrets/logto_secret.txt")" = "logto-fixed-secret" ]]
check "secret contents match env values" $?

dirmode="$(ls -ld "${TMP}/secrets" | cut -c1-10)"
[[ "${dirmode}" = "drwx------" ]]
check "secret directory is 0700" $?

# 2) 缺必填 → exit 1 且指名，不落任何文件
grep -v '^PG_PASSWORD=' "${TMP}/good.env" > "${TMP}/missing.env"
out="$(bash "${SCRIPT}" "${TMP}/missing.env" "${TMP}/sec2" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD" && [[ ! -e "${TMP}/sec2/pg_password.txt" ]]
check "missing required key fails with exit 1 and names it" $?

# 3) changeme 占位 → exit 1
sed 's/^PG_PASSWORD=.*/PG_PASSWORD=changeme/' "${TMP}/good.env" > "${TMP}/placeholder.env"
out="$(bash "${SCRIPT}" "${TMP}/placeholder.env" "${TMP}/sec3" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD"
check "changeme placeholder is rejected" $?

# 3b) 带尾随空白的 changeme 同样是占位 → exit 1（旧口径原样留下，绕过检查写成真密码）
sed 's/^PG_PASSWORD=.*/PG_PASSWORD=changeme /' "${TMP}/good.env" > "${TMP}/placeholder-ws.env"
out="$(bash "${SCRIPT}" "${TMP}/placeholder-ws.env" "${TMP}/sec3b" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD" && [[ ! -e "${TMP}/sec3b/pg_password.txt" ]]
check "changeme with trailing whitespace is rejected" $?

# 3c) changeme 带内联注释同样是占位 → exit 1（旧口径值变 `changeme # ...` 绕过检查）
sed 's/^PG_PASSWORD=.*/PG_PASSWORD=changeme # fill me later/' "${TMP}/good.env" > "${TMP}/placeholder-comment.env"
out="$(bash "${SCRIPT}" "${TMP}/placeholder-comment.env" "${TMP}/sec3c" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD" && [[ ! -e "${TMP}/sec3c/pg_password.txt" ]]
check "changeme with inline comment is rejected" $?

# 3d) 引号内带前导空白的 changeme：`PG_PASSWORD=" changeme"`。旧口径只去尾部空白，
#     判成真口令写出 `" changeme"` 并 exit 0（实测，round 30）。占位判定必须两端 trim。
sed 's/^PG_PASSWORD=.*/PG_PASSWORD=" changeme"/' "${TMP}/good.env" > "${TMP}/placeholder-lead.env"
out="$(bash "${SCRIPT}" "${TMP}/placeholder-lead.env" "${TMP}/sec3d" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD" && [[ ! -e "${TMP}/sec3d/pg_password.txt" ]]
check "leading-whitespace changeme placeholder is rejected" $?

# 3e) LOGTO_APP_SECRET=" changeme" 同型：必须走自动生成而不是把占位值落盘。
sed 's/^LOGTO_APP_SECRET=.*/LOGTO_APP_SECRET=" changeme"/' "${TMP}/good.env" > "${TMP}/logto-lead.env"
out="$(bash "${SCRIPT}" "${TMP}/logto-lead.env" "${TMP}/sec3e" 2>&1)"; rc=$?
logto_written="$(cat "${TMP}/sec3e/logto_secret.txt" 2>/dev/null || true)"
[[ ${rc} -eq 0 && "${logto_written}" =~ ^[0-9a-f]{32}$ && "${logto_written}" != "changeme" ]]
check "leading-whitespace logto placeholder is regenerated, not persisted" $?

# 4) 引号包裹的值去掉引号、保留空格
cat > "${TMP}/quoted.env" <<'EOF'
export PG_PASSWORD="quoted pass phrase"
MINIO_USER='quoted-user'
MINIO_PASSWORD=minio-pass-2
GRAFANA_PASSWORD=graf-pass-2
EOF
bash "${SCRIPT}" "${TMP}/quoted.env" "${TMP}/sec4" >/dev/null 2>&1
[[ "$(cat "${TMP}/sec4/pg_password.txt")" = "quoted pass phrase" && \
   "$(cat "${TMP}/sec4/minio_user.txt")" = "quoted-user" ]]
check "quoted values are unwrapped and preserved" $?

# 5) 缺 LOGTO_APP_SECRET → 自动生成 32 位 hex
grep -v '^LOGTO_APP_SECRET=' "${TMP}/good.env" > "${TMP}/nologto.env"
bash "${SCRIPT}" "${TMP}/nologto.env" "${TMP}/sec5" >/dev/null 2>&1
generated="$(cat "${TMP}/sec5/logto_secret.txt")"
[[ ${#generated} -eq 32 ]] && echo "${generated}" | grep -qE '^[0-9a-f]{32}$'
check "absent logto secret is generated as 32 hex chars" $?

# 5b) 缺 LOGTO_APP_SECRET 且**两个生成器都缺**（无 openssl、无 od）：旧口径写 0 字节
#     logto_secret.txt 并 exit 0（实测），安装报告说「5 个 secret 已写入」而容器拿到空口令。
#     现口径：具名 BLOCKED_ENV exit 2，且不落任何 secret 文件。
NOGEN="${TMP}/nogen-bin"
mkdir -p "${NOGEN}"
for tool in bash sed tail tr mkdir chmod printf cat grep; do
    p="$(command -v "${tool}" 2>/dev/null)" && ln -sf "${p}" "${NOGEN}/${tool}"
done
grep -v '^LOGTO_APP_SECRET=' "${TMP}/good.env" > "${TMP}/nogen.env"
out="$(PATH="${NOGEN}" bash "${SCRIPT}" "${TMP}/nogen.env" "${TMP}/sec5b" 2>&1)"; rc=$?
[[ ${rc} -eq 2 ]] && grep -q "缺 openssl 与 od" <<<"${out}" && [[ ! -e "${TMP}/sec5b/logto_secret.txt" ]]
check "missing openssl and od is BLOCKED_ENV exit 2, not an empty secret" $?

# 6) 无参数 → exit 2；env 文件不存在 → exit 2
bash "${SCRIPT}" >/dev/null 2>&1; rc1=$?
bash "${SCRIPT}" "${TMP}/nope.env" "${TMP}/sec6" >/dev/null 2>&1; rc2=$?
[[ ${rc1} -eq 2 && ${rc2} -eq 2 ]]
check "usage and missing env file exit 2" $?

# 9) install.sh：docker compose up 失败必须 exit 1（旧口径无 set -e，报「已安装」exit 0）
mkdir -p "${TMP}/fakebin" "${TMP}/inst/bundle-9.9/scripts"
cp "${SCRIPT}" "${TMP}/inst/bundle-9.9/scripts/prepare-secrets.sh"
cp "${BUNDLE_DIR}/env.install.template" "${TMP}/inst/bundle-9.9/"
printf 'services: {}\n' > "${TMP}/inst/bundle-9.9/docker-compose.yaml"
tar -czf "${TMP}/inst/bundle-9.9.tar.gz" -C "${TMP}/inst/bundle-9.9" .
printf '#!/bin/bash\nif [[ "$1" == "info" ]]; then exit 0; fi\nexit 1\n' > "${TMP}/fakebin/docker"
chmod +x "${TMP}/fakebin/docker"
cp "${TMP}/good.env" "${TMP}/inst/.env"
(
  cd "${TMP}/inst"
  out="$(PATH="${TMP}/fakebin:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.9 2>&1)"; rc=$?
  [[ ${rc} -eq 1 ]] && ! grep -q "入口: MCP" <<<"${out}"
)
check "failed docker compose up is not reported as installed" $?

# 4b) 引号包裹的口令内含 `#` 必须原样保留（旧口径先去引号、再按注释截断：
#     `"quoted pass # phrase"` 被写成 `quoted pass `，密码错但 exit 0）
cat > "${TMP}/hash.env" <<'EOF'
PG_PASSWORD="quoted pass # phrase"
MINIO_USER=u
MINIO_PASSWORD=minio-pass-3
GRAFANA_PASSWORD=graf-pass-3
EOF
bash "${SCRIPT}" "${TMP}/hash.env" "${TMP}/sec4b" >/dev/null 2>&1; rc=$?
[[ ${rc} -eq 0 && "$(cat "${TMP}/sec4b/pg_password.txt")" = "quoted pass # phrase" ]]
check "quoted '#' in password is preserved (not a comment)" $?

# 4c) 引号内的 changeme + 尾随空格仍是占位
sed 's/^PG_PASSWORD=.*/PG_PASSWORD="changeme "/' "${TMP}/good.env" > "${TMP}/ph-quoted.env"
out="$(bash "${SCRIPT}" "${TMP}/ph-quoted.env" "${TMP}/sec4c" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && echo "${out}" | grep -q "PG_PASSWORD"
check "quoted changeme with trailing space is rejected" $?

# ---- 一键安装链：tarball → .env 种子 → secret → compose ----
mkdir -p "${TMP}/fakebin2"
printf '#!/bin/bash\nif [[ "$1" == "info" ]]; then exit 0; fi\nexit 0\n' > "${TMP}/fakebin2/docker"
chmod +x "${TMP}/fakebin2/docker"

make_bundle() { # $1=bundle 目录 $2=yes|no 是否放 docker-compose.yaml
    mkdir -p "${1}/scripts"
    cp "${SCRIPT}" "${1}/scripts/prepare-secrets.sh"
    cp "${BUNDLE_DIR}/env.install.template" "${1}/env.install.template"
    [[ "${2}" == "yes" ]] && printf 'services: {}\n' > "${1}/docker-compose.yaml"
    return 0
}

# 10) 首次运行生成 .env（旧口径拷 `.env.bundle.template`——该名被 .gitignore 吞掉、
#     从未随包，cp 失败后 .env 永远生成不了）
mkdir -p "${TMP}/inst10"
make_bundle "${TMP}/inst10/bundle-9.7" yes
tar -czf "${TMP}/inst10/bundle-9.7.tar.gz" -C "${TMP}/inst10/bundle-9.7" .
(cd "${TMP}/inst10" && PATH="${TMP}/fakebin2:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.7 >/dev/null 2>&1); rc=$?
[[ ${rc} -eq 1 && -f "${TMP}/inst10/.env" ]] && grep -q '^PG_PASSWORD=changeme' "${TMP}/inst10/.env"
check "first install run generates .env from packaged env.install.template" $?

# 10b) 填好 .env 后重跑：secret 落盘、compose 拉起、打印入口
cat > "${TMP}/inst10/.env" <<'EOF'
PG_PASSWORD=pg-real-123
MINIO_USER=lex-minio
MINIO_PASSWORD=minio-real-123
GRAFANA_PASSWORD=graf-real-123
EOF
(cd "${TMP}/inst10" && PATH="${TMP}/fakebin2:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.7 >"${TMP}/inst10/run.log" 2>&1); rc=$?
[[ ${rc} -eq 0 ]] && grep -q '入口: MCP' "${TMP}/inst10/run.log" \
    && [[ -f "${TMP}/inst10/bundle-9.7/secrets/pg_password.txt" ]]
check "second install run installs with secrets from .env" $?

# 10c) build-bundle 必须把运行时模板随包拷贝（否则上面的 10/10b 在真 bundle 上不可复现）
grep -q 'env\.install\.template' "${BUNDLE_DIR}/scripts/build-bundle.sh"
check "build-bundle packages env.install.template" $?

# 11) bundle 缺 docker-compose.yaml：不得报「已安装」
mkdir -p "${TMP}/inst11"
make_bundle "${TMP}/inst11/bundle-9.6" no
printf 'PG_PASSWORD=pg-real-123\nMINIO_USER=u\nMINIO_PASSWORD=minio-real-123\nGRAFANA_PASSWORD=graf-real-123\n' > "${TMP}/inst11/.env"
tar -czf "${TMP}/inst11/bundle-9.6.tar.gz" -C "${TMP}/inst11/bundle-9.6" .
(cd "${TMP}/inst11" && PATH="${TMP}/fakebin2:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.6 >"${TMP}/inst11/run.log" 2>&1); rc=$?
[[ ${rc} -eq 1 ]] && ! grep -q '入口: MCP' "${TMP}/inst11/run.log" && grep -q 'docker-compose.yaml' "${TMP}/inst11/run.log"
check "bundle without docker-compose.yaml is not reported as installed" $?

# 13) `--version` 缺值不得把下一个参数当版本号：`install.sh --version` 旧口径
#     shift 越界后 `$2` 为空、`--version` 被当版本安装，错装成 bundle-.tar.gz。
mkdir -p "${TMP}/inst13"
(cd "${TMP}/inst13" && PATH="${TMP}/fakebin2:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version >"${TMP}/inst13/run.log" 2>&1); rc13=$?
missing_version_ok=1
if [[ ${rc13} -eq 1 ]] && ! grep -q '入口: MCP' "${TMP}/inst13/run.log"; then
    missing_version_ok=0
fi
check "missing --version value is a usage error" ${missing_version_ok}

# 14) 宿主机挂载路径必须在 compose up 之前落到卷上：旧口径只把 .env 传给 compose
#     （--env-file），构建期把路径烘进 bundle 的 {{MODEL_WEIGHTS_HOST_PATH}} 占位
#     在安装机上不被替换，`lex-model-weights` 卷 device 变成字面占位，up 时才炸——
#     而 install.sh 已经打印「安装成功」。现口径：compose 里卷是 external，
#     install.sh 用 .env 的路径在安装机上 docker volume create。
mkdir -p "${TMP}/inst14/bundle-9.4/scripts"
cp "${SCRIPT}" "${TMP}/inst14/bundle-9.4/scripts/prepare-secrets.sh"
cp "${BUNDLE_DIR}/env.install.template" "${TMP}/inst14/bundle-9.4/"
printf 'services: {}\n' > "${TMP}/inst14/bundle-9.4/docker-compose.yaml"
tar -czf "${TMP}/inst14/bundle-9.4.tar.gz" -C "${TMP}/inst14/bundle-9.4" .
printf 'PG_PASSWORD=pg-real-123\nMINIO_USER=u\nMINIO_PASSWORD=minio-real-123\nGRAFANA_PASSWORD=graf-real-123\nMODEL_WEIGHTS_HOST_PATH=/var/lib/lex-models\nDATA_PACKAGES_HOST_PATH=/var/lib/lex-data\n' > "${TMP}/inst14/.env"
mkdir -p "${TMP}/fakebin3"
printf '#!/bin/bash\nif [[ "$1" == "info" ]]; then exit 0; fi\nfor a in "$@"; do printf "%%s\\n" "$a" >> "%s/inst14/docker-calls.log"; done\nexit 0\n' "${TMP}" > "${TMP}/fakebin3/docker"
chmod +x "${TMP}/fakebin3/docker"
(cd "${TMP}/inst14" && PATH="${TMP}/fakebin3:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.4 >"${TMP}/inst14/run.log" 2>&1); rc14=$?
host_paths_ok=1
if [[ ${rc14} -eq 0 ]] \
   && grep -q '/var/lib/lex-models' "${TMP}/inst14/docker-calls.log" 2>/dev/null \
   && grep -q '/var/lib/lex-data' "${TMP}/inst14/docker-calls.log" 2>/dev/null; then
    host_paths_ok=0
fi
check "install exports MODEL/DATA host paths to compose up" ${host_paths_ok}

# 14b) 同名卷已绑定到别的路径：docker volume create 会静默保留旧 opts，不检查就会把
#      「换了 .env 路径但没生效」当安装成功。inspect 返回旧 device 时必须 exit 1。
mkdir -p "${TMP}/inst15/bundle-9.3/scripts" "${TMP}/fakebin4"
cp "${SCRIPT}" "${TMP}/inst15/bundle-9.3/scripts/prepare-secrets.sh"
cp "${BUNDLE_DIR}/env.install.template" "${TMP}/inst15/bundle-9.3/"
printf 'services: {}\n' > "${TMP}/inst15/bundle-9.3/docker-compose.yaml"
tar -czf "${TMP}/inst15/bundle-9.3.tar.gz" -C "${TMP}/inst15/bundle-9.3" .
printf 'PG_PASSWORD=pg-real-123\nMINIO_USER=u\nMINIO_PASSWORD=minio-real-123\nGRAFANA_PASSWORD=graf-real-123\nMODEL_WEIGHTS_HOST_PATH=/var/lib/lex-models-new\nDATA_PACKAGES_HOST_PATH=/var/lib/lex-data\n' > "${TMP}/inst15/.env"
printf '#!/bin/bash\nif [[ "$1" == "info" ]]; then exit 0; fi\nif [[ "$1" == "volume" && "$2" == "inspect" ]]; then printf "%%s\\n" "/var/lib/lex-models-old"; exit 0; fi\nexit 0\n' > "${TMP}/fakebin4/docker"
chmod +x "${TMP}/fakebin4/docker"
(cd "${TMP}/inst15" && PATH="${TMP}/fakebin4:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.3 >"${TMP}/inst15/run.log" 2>&1); rc15=$?
[[ ${rc15} -eq 1 ]] && grep -q '不一致' "${TMP}/inst15/run.log" && ! grep -q '入口: MCP' "${TMP}/inst15/run.log"
check "volume rebound to a different host path fails instead of installing" $?

# 12) 坏 tarball：解包失败必须 exit 1（旧口径 `tar ... 2>/dev/null || true` 吞掉，
#     目录里残留的旧文件照常被当成新安装跑完）
mkdir -p "${TMP}/inst12"
make_bundle "${TMP}/inst12/bundle-9.5" yes
printf 'PG_PASSWORD=pg-real-123\nMINIO_USER=u\nMINIO_PASSWORD=minio-real-123\nGRAFANA_PASSWORD=graf-real-123\n' > "${TMP}/inst12/.env"
printf 'not-a-tarball' > "${TMP}/inst12/bundle-9.5.tar.gz"
(cd "${TMP}/inst12" && PATH="${TMP}/fakebin2:${PATH}" bash "${BUNDLE_DIR}/install.sh" --version 9.5 >"${TMP}/inst12/run.log" 2>&1); rc=$?
[[ ${rc} -eq 1 ]] && ! grep -q '入口: MCP' "${TMP}/inst12/run.log"
check "corrupt bundle tarball fails instead of installing leftovers" $?

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
