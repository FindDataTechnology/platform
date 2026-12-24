#!/usr/bin/env bash
# 3.1 CI 守卫回归：明文密钥扫描逐条红绿对照（审核 must-fix：同行 _FILE 豁免掩盖真密钥）。
# 跑法: bash offline-deliverables/3.1-fullstack-bundle/tests/test_ci_guards.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$(cd "${HERE}/.." && pwd)"
SCRIPT="${BUNDLE_DIR}/scripts/ci-guards.sh"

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

# 探针骨架：registry.local 镜像(非云端清单成员) + 三个必需 secret 已定义，
# 使 guard 的 1-4 节不误报，只留第 5 节明文密钥扫描作为真判点。
probe() { # $1 文件名  $2 environment 行内容
    cat > "${TMP}/${1}" <<EOF
services:
  db:
    image: registry.local/fd-lex/db@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    environment:
      ${2}
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
EOF
}

expect_red() { # $1 描述 $2 文件名：guard 应 exit 1 且命中明文密钥
    out="$(bash "${SCRIPT}" "${TMP}/${2}" 2>&1)"; rc=$?
    if [[ ${rc} -eq 1 ]] && grep -q '明文密钥' <<<"${out}"; then
        check "$1" 0
    else
        check "$1" 1
    fi
}

expect_green() { # $1 描述 $2 文件名：guard 应 exit 0 且无明文密钥
    out="$(bash "${SCRIPT}" "${TMP}/${2}" 2>&1)"; rc=$?
    if [[ ${rc} -eq 0 ]] && ! grep -q '明文密钥' <<<"${out}"; then
        check "$1" 0
    else
        check "$1" 1
    fi
}

# 1. 干净模板应 PASS（占位镜像只 WARN）
out="$(bash "${SCRIPT}" "${BUNDLE_DIR}/docker-compose.lex-full.yaml.template" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '明文密钥' <<<"${out}"; then
    check "clean template passes guard" 0
else
    check "clean template passes guard" 1
fi

# 2. 干净样本应 PASS
out="$(bash "${SCRIPT}" "${BUNDLE_DIR}/sample/docker-compose.clean.yaml" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '明文密钥' <<<"${out}"; then
    check "clean sample passes guard" 0
else
    check "clean sample passes guard" 1
fi

# 3. 同行既有明文密钥又有 _FILE 引用：必须 FAIL（must-fix 回归；旧口径整行豁免盖绿）
probe "same-line.yaml" 'POSTGRES_PASSWORD: literalSecret123, OTHER_PASSWORD_FILE: /run/secrets/other'
expect_red "same-line literal secret + _FILE ref reds" "same-line.yaml"

# 4. 单独明文密钥也应 FAIL
probe "plain.yaml" 'POSTGRES_PASSWORD: anotherSecret456'
expect_red "plain literal secret reds" "plain.yaml"

# 5. 只 _FILE 引用应 PASS（引证不得误杀）
probe "only-file.yaml" 'POSTGRES_PASSWORD_FILE: /run/secrets/pg_password'
expect_green "_FILE ref alone passes" "only-file.yaml"

# 6. 模板占位（${VAR}/{{VAR}}）应 PASS——片段口径不误报占位值
probe "placeholder.yaml" 'POSTGRES_PASSWORD: "\${PG_PASSWORD}", MINIO_ROOT_PASSWORD: "{{MINIO_ROOT_PASSWORD}}"'
expect_green "template placeholders pass" "placeholder.yaml"

# 7. 含空格口令（round-8 回归）应 FAIL
probe "spacey.yaml" 'POSTGRES_PASSWORD: "my secret pass 2026"'
expect_red "space-containing password reds" "spacey.yaml"

# 8. 小写键名的明文口令：design §安全与隔离 SMK-20 的 grep 是 `(password|secret|key)`，
#    旧口径只认大写，`password: hunter2` 整条漏判 PASS（实测）。
probe "lowercase-pass.yaml" 'password: hunter2'
expect_red "lowercase literal password reds" "lowercase-pass.yaml"

# 9. 业务镜像只在 `@sha256:` 后带垃圾值：旧口径按「出现过 @sha256:」算已锁，
#    `@sha256:zzz` 判 PASS（实测）。digest 锁定必须是 sha256:64hex。
cat > "${TMP}/bad-digest.yaml" <<'EOF'
services:
  db:
    image: registry.local/fd-lex/db@sha256:zzz
    environment:
      POSTGRES_PASSWORD_FILE: /run/secrets/pg_password
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
EOF
out="$(bash "${SCRIPT}" "${TMP}/bad-digest.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q 'digest 非法' <<<"${out}"
check "malformed business digest reds" $?

# 10. 基础镜像带垃圾 digest：旧口径走 WARN 分支（默认运行 exit 0），^postgres@sha256:zzz
#     被当「没锁、可接受」（实测）。锁错与没锁都是不可复核，必须 FAIL。
cat > "${TMP}/bad-infra-digest.yaml" <<'EOF'
services:
  db:
    image: postgres@sha256:zzz
    environment:
      POSTGRES_PASSWORD_FILE: /run/secrets/pg_password
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
EOF
out="$(bash "${SCRIPT}" "${TMP}/bad-infra-digest.yaml" 2>&1)"; rc=$?
# 断言只看「非法 digest 被判红」：grep -n 把 `3:` 行号留在 img 里，`postgres` 在旧代码里
# 也算不进 INFRA_RE、落进业务分支；两处都是 FAIL，判据是 digest 非法被点名。
[[ ${rc} -eq 1 ]] && grep -q '镜像 digest 非法' <<<"${out}"
check "malformed infra digest reds" $?

# 11. 基础镜像名放在任意外部仓库：旧口径按「名在 INFRA_RE」就走基础分支，未锁 digest
#     只 WARN、私有仓库检查也不跑，`evil.example.com/acme/node:18` 实测 PASSED exit 0。
cat > "${TMP}/infra-name-elsewhere.yaml" <<'EOF'
services:
  app:
    image: evil.example.com/acme/node:18
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
EOF
out="$(bash "${SCRIPT}" "${TMP}/infra-name-elsewhere.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '业务镜像未锁 @sha256 digest' <<<"${out}"
check "infra-named image from unknown registry is treated as business" $?

# 12. 最干净的基础镜像（无仓库前缀 + 合法 digest）：旧口径的 base 带着 grep 的 `3:    `
#     行号前缀，判不进 INFRA_RE，落业务分支被「不在私有仓库」判红（实测 FAIL）。
cat > "${TMP}/clean-infra.yaml" <<'EOF'
services:
  db:
    image: postgres@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
EOF
out="$(bash "${SCRIPT}" "${TMP}/clean-infra.yaml" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '不在私有仓库' <<<"${out}"; then
    check "bare public infra image with valid digest passes" 0
else
    check "bare public infra image with valid digest passes" 1
fi

# 13. 引用但未声明的 secret：`secrets:` 列表与 `*_FILE: /run/secrets/<name>` 两种引用
#     形态都要查。旧口径只查三个必需项是否定义，悬空引用（compose up 会直接报
#     undefined secret）仍 PASSED exit 0（实测）。
cat > "${TMP}/dangling-secret.yaml" <<'YAML'
services:
  logto:
    image: registry.local/fd-lex/logto@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    environment:
      LOGTO_APP_SECRET_FILE: /run/secrets/logto_secret
    secrets:
      - logto_secret
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/dangling-secret.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q 'logto_secret' <<<"${out}"
check "dangling secret reference reds" $?

# 14. 已声明的可选 secret（logto_secret / grafana_password）不得误报。
cat > "${TMP}/declared-secrets.yaml" <<'YAML'
services:
  logto:
    image: registry.local/fd-lex/logto@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    environment:
      LOGTO_APP_SECRET_FILE: /run/secrets/logto_secret
      GF_SECURITY_ADMIN_PASSWORD__FILE: /run/secrets/grafana_password
    secrets:
      - logto_secret
      - grafana_password
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
  logto_secret: {file: ./x}
  grafana_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/declared-secrets.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 0 ]] && ! grep -q '未在顶层 secrets 声明' <<<"${out}"
check "declared optional secrets pass the dangling check" $?

# 15. flow 风格 compose：`db: {image: "evil.example.com/biz:latest"}` 的 image 不在行首，
#     旧口径 `grep '^\s*image:'` 一条都看不到，业务镜像不锁 digest / 不在私有仓库
#     整份 compose 仍 PASSED exit 0（实测）。镜像 inventory 必须按文本抽，不按行首。
cat > "${TMP}/flow-image.yaml" <<'YAML'
services: {db: {image: "evil.example.com/biz:latest"}}
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/flow-image.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '坏业务镜像\|业务镜像未锁' <<<"${out}" \
    && grep -q 'evil.example.com/biz:latest' <<<"${out}"
check "flow-style business image is inspected and reds" $?

# 15b. YAML 键名带引号或空格：`"image": "svc:latest"` / `image : "svc:latest"` 都是
#      合法 YAML，旧口径只认紧贴的裸 `image:`，两条都抽不到——未锁 digest、非私有仓库
#      的业务镜像整份 compose 判 PASSED exit 0（实测）。镜像 inventory 必须认这两种写法。
cat > "${TMP}/quoted-image-key.yaml" <<'YAML'
services:
  a:
    "image": "evil.example.com/acme/quoted:latest"
  b:
    image : "evil.example.com/acme/spaced:latest"
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/quoted-image-key.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] \
    && grep -q 'evil.example.com/acme/quoted:latest' <<<"${out}" \
    && grep -q 'evil.example.com/acme/spaced:latest' <<<"${out}"
check "quoted/space image keys are inventoried and red" $?

# 16. `SECRET_KEY` / `PRIVATE_KEY` / `apikey` 字面量：design SMK-20 的键名语义是
#     `(password|secret|key)`，旧口径只认 PASSWORD/SECRET/API_KEY/TOKEN 四种具体写法，
#     这三类全部漏判 PASS（实测）。复合键名以 KEY 结尾都要抓。
for probe_key in 'SECRET_KEY: abc12345' 'PRIVATE_KEY: abc12345' 'apikey: abc12345'; do
    probe "key-shape.yaml" "${probe_key}"
    expect_red "literal '${probe_key%%:*}' reds" "key-shape.yaml"
done

# 17. 必需 secret 被服务级 environment 同名键顶替：`environment: {pg_password: ${PG_PASSWORD}}`
#     且顶层无 secrets 段，旧口径 `grep '^\s*pg_password:'` 判「已定义」→ PASSED exit 0
#     （实测），但 compose 的 secret 注入源只有顶层 secrets 段，up 时根本没有该 secret。
cat > "${TMP}/svc-env-secret.yaml" <<'YAML'
services:
  db:
    image: postgres@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    environment:
      pg_password: ${PG_PASSWORD}
      minio_user: ${MINIO_USER}
      minio_password: ${MINIO_PASSWORD}
YAML
out="$(bash "${SCRIPT}" "${TMP}/svc-env-secret.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '未在顶层 secrets 段声明' <<<"${out}"
check "service-level env key does not satisfy required secret" $?

# 18. CRLF 的编排文件：`@sha256:<64hex>\r` 旧口径不算合法 digest（实测判「基础镜像
#     digest 非法」），干净的 compose 在 Windows 检出后必红。剥 \r 后应与 LF 同判。
printf 'services:\r\n  db:\r\n    image: postgres@sha256:%s\r\n    environment:\r\n      POSTGRES_PASSWORD_FILE: /run/secrets/pg_password\r\nsecrets:\r\n  pg_password: {file: ./x}\r\n  minio_user: {file: ./x}\r\n  minio_password: {file: ./x}\r\n' \
    "$(printf 'a%.0s' {1..64})" > "${TMP}/crlf.yaml"
out="$(bash "${SCRIPT}" "${TMP}/crlf.yaml" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q 'digest 非法' <<<"${out}"; then
    check "CRLF compose with a valid digest passes" 0
else
    check "CRLF compose with a valid digest passes" 1
fi

# 19. 模板占位不能被 flow 展开吞掉：`"{{IMAGE}}@{{DIGEST}}"` 里的花括号若被当 flow
#     分隔符拆散，image 会变成空 token、整条丢失——12 个占位一条不剩，守卫却打
#     PASSED 且 0 WARN（实测中间的坏版本）。模板必须报满 12 条「未解析 digest」WARN。
out="$(bash "${SCRIPT}" "${BUNDLE_DIR}/docker-compose.lex-full.yaml.template" 2>&1)"; rc=$?
placeholder_warns="$(grep -c '镜像仍为构建期占位' <<<"${out}")"
[[ ${rc} -eq 0 && "${placeholder_warns}" -eq 12 ]]
check "template keeps all 12 placeholder images visible to the guard" $?

# 20. compose 里一条 image 都没抽到（只有 secrets 段）：没有镜像可查不等于「镜像都锁了」。
#     旧口径镜像循环 0 次、四条检查全绿 → PASSED exit 0（实测）；空 inventory 必须 FAIL。
cat > "${TMP}/no-images.yaml" <<'YAML'
services: {}
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/no-images.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '未从 compose 抽到任何 image' <<<"${out}"
check "compose without any image is FAIL, not PASSED" $?

# 21. 私有仓里的同名基础镜像未锁 digest：旧口径把 ccr/registry.local 算进「公共仓库」，
#     `ccr.ccs.tencentyun.com/finddata/postgres:16` 落基础分支只 WARN 就 PASSED（实测）。
cat > "${TMP}/ccr-infra-no-digest.yaml" <<'YAML'
services:
  db:
    image: ccr.ccs.tencentyun.com/finddata/postgres:16
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/ccr-infra-no-digest.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '业务镜像未锁 @sha256 digest' <<<"${out}"
check "private-registry infra-named image without digest is FAIL" $?

# 22. 服务级 secrets 引用写成同行 flow 列表：`secrets: [logto_secret]`。旧口径只认块列表
#     的 `- name` 行，flow 列表整条抽不到——引用未声明 secret 的 compose 仍 PASSED exit 0
#     （实测，compose up 会直接报 undefined secret），round 30 收口。
cat > "${TMP}/flow-secret-ref.yaml" <<'YAML'
services:
  logto:
    image: registry.local/fd-lex/logto@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    secrets: [logto_secret]
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/flow-secret-ref.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '未在顶层 secrets 声明' <<<"${out}" \
    && grep -q 'logto_secret' <<<"${out}"
check "flow-list secrets reference reds when undeclared" $?

# 23. 服务级 secrets 用 long syntax（`- source: name`）：旧口径列表项正则只认裸名字、
#     不认 `source:` 键，未声明也 PASSED exit 0（实测）。短写法的引号形态与行尾注释同型。
cat > "${TMP}/long-secret-ref.yaml" <<'YAML'
services:
  logto:
    image: registry.local/fd-lex/logto@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    secrets:
      - source: logto_secret
        target: logto_secret
      - source: "other_secret"
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/long-secret-ref.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q '未在顶层 secrets 声明' <<<"${out}" \
    && grep -q 'logto_secret' <<<"${out}" && grep -q 'other_secret' <<<"${out}"
check "long-syntax secrets reference reds both names" $?

# 24. 短写法带引号 / 带行尾注释：`- "a"`、`- a # note`。旧口径正则要求整行只有裸名字，
#     两种合法 YAML 都漏判 PASSED exit 0（实测）。
cat > "${TMP}/quoted-commented-secret-ref.yaml" <<'YAML'
services:
  logto:
    image: registry.local/fd-lex/logto@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    secrets:
      - "quoted_secret"
      - commented_secret # 行尾注释不是引用的一部分
secrets:
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/quoted-commented-secret-ref.yaml" 2>&1)"; rc=$?
[[ ${rc} -eq 1 ]] && grep -q 'quoted_secret' <<<"${out}" \
    && grep -q 'commented_secret' <<<"${out}"
check "quoted and commented short-form secrets references red" $?

# 25. 顶层 secrets 写成同行 flow 映射、且行尾带注释：`secrets: {name: {file: ...}}  # ...`。
#     解析器必须同时认出流式声明（否则已声明误报）且服务引用不得误报。
cat > "${TMP}/flow-declared-secrets.yaml" <<'YAML'
services:
  logto:
    image: registry.local/fd-lex/logto@sha256:0a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9
    secrets: [logto_secret, "grafana_password"]
secrets: {pg_password: {file: ./x}, minio_user: {file: ./x}, minio_password: {file: ./x}, logto_secret: {file: ./x}, grafana_password: {file: ./x}}  # optional
YAML
out="$(bash "${SCRIPT}" "${TMP}/flow-declared-secrets.yaml" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '未在顶层 secrets 声明' <<<"${out}"; then
    check "flow-mapping secrets declarations satisfy flow-list references" 0
else
    check "flow-mapping secrets declarations satisfy flow-list references" 1
fi

# 26. 顶层 secrets 段行尾带注释（`secrets: # 注释`）：旧口径段头正则要求行尾只有空白，
#     段没进入 → DECLARED 为空，干净的 compose 被误报未声明（偏严格但仍是假红）。
cat > "${TMP}/commented-secrets-header.yaml" <<'YAML'
services:
  db:
    image: postgres@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    environment:
      POSTGRES_PASSWORD_FILE: /run/secrets/pg_password
secrets:   # 顶层声明
  pg_password: {file: ./x}
  minio_user: {file: ./x}
  minio_password: {file: ./x}
YAML
out="$(bash "${SCRIPT}" "${TMP}/commented-secrets-header.yaml" 2>&1)"; rc=$?
if [[ ${rc} -eq 0 ]] && ! grep -q '未在顶层 secrets 声明' <<<"${out}"; then
    check "secrets block header with trailing comment still declares" 0
else
    check "secrets block header with trailing comment still declares" 1
fi

echo "----"
echo "shell_assertions=$((pass + fail)) failed=${fail}"
[[ ${fail} -eq 0 ]]
