#!/usr/bin/env bash
# 在任意一台机器上装 credential ability 运行时（POSIX）。
#
# 为什么需要它：能力没装到某台机器时，agent 在那边只能退化去翻 ~/.ssh / secrets/*.json。
# 装了之后 `facet cred` 会在缺运行时的地方显式报 CRED_RUNTIME_MISSING，并给出这条命令。
#
# 用法：
#   bash scripts/install-cred-runtime.sh              # 用仓库里的实现，装策略，建空 vault
#   bash scripts/install-cred-runtime.sh --no-policies
#   FACET_CRED_RUNTIME_DIR=/opt/facet-cred bash scripts/install-cred-runtime.sh
#
# 幂等：重复跑只覆盖运行时文件，不动已有 vault 与 master.key。

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="${FACET_CRED_RUNTIME_DIR:-$HOME/.facet/runtime}"
CRED_DIR="${FACET_CRED_DIR:-$HOME/.facet/credentials}"
BIN_DIR="${FACET_CRED_BIN_DIR:-$HOME/.local/bin}"
WITH_POLICIES=1

for arg in "$@"; do
  case "$arg" in
    --no-policies) WITH_POLICIES=0 ;;
    --help|-h) sed -n '2,16p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "未知参数：$arg" >&2; exit 2 ;;
  esac
done

command -v node >/dev/null || { echo "缺 node（>=20）" >&2; exit 2; }
NODE_BIN="$(command -v node)"

mkdir -p "$RUNTIME_DIR/lib" "$RUNTIME_DIR/facet/cli" "$CRED_DIR" "$BIN_DIR"
chmod 700 "$CRED_DIR" 2>/dev/null || true

# 依赖闭包只有 4 个文件（含 rbac 裁决与条件求值），按原目录结构拷，避免两份实现漂移。
for f in lib/credential-vault.js lib/rbac-decision.js lib/rbac-conditions.js facet/cli/cred-commands.mjs; do
  [ -f "$REPO_ROOT/$f" ] || { echo "缺文件：$REPO_ROOT/$f" >&2; exit 2; }
  cp "$REPO_ROOT/$f" "$RUNTIME_DIR/$f"
done

if [ "$WITH_POLICIES" = 1 ]; then
  # 已有策略不覆盖：机器上的授权是"已决事实"，装能力不该悄悄重置它。
  if [ -f "$CRED_DIR/policies.json" ]; then
    echo "策略已存在，保留：$CRED_DIR/policies.json"
  else
    cp "$REPO_ROOT/config/rbac/credentials.policies.json" "$CRED_DIR/policies.json"
    chmod 600 "$CRED_DIR/policies.json"
  fi
fi

cat > "$BIN_DIR/facet-cred" <<EOF
#!/usr/bin/env bash
exec "$NODE_BIN" "$RUNTIME_DIR/facet/cli/cred-commands.mjs" "\$@"
EOF
chmod 755 "$BIN_DIR/facet-cred"

echo "runtime  $RUNTIME_DIR"
echo "vault    $CRED_DIR"
echo "entry    $BIN_DIR/facet-cred"
FACET_CRED_AUDIT_LOG="${FACET_CRED_AUDIT_LOG:-$CRED_DIR/audit.log}" "$BIN_DIR/facet-cred" init
FACET_CRED_AUDIT_LOG="${FACET_CRED_AUDIT_LOG:-$CRED_DIR/audit.log}" "$BIN_DIR/facet-cred" doctor || true
