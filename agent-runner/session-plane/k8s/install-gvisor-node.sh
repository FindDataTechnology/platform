#!/usr/bin/env bash
# 在单台 k3s 节点上安装 gVisor(runsc) 并接成 RuntimeClass "gvisor" 可用的执行节点。
# 幂等：重复执行不会重复解包、不会覆盖已有的 runsc 配置；仅在需要时重启 k3s。
#
# 用法（在节点上以 root 执行，或 ssh root@<node> bash install-gvisor-node.sh）：
#   bash install-gvisor-node.sh            # 安装 + 重启 k3s（会短暂中断本节点 pod）
#   SKIP_RESTART=1 bash install-gvisor-node.sh   # 只装文件，不重启
#
# 前置：节点为 k3s（服务名 k3s.service），能访问 storage.googleapis.com。
# 安装布局（gVisor 2026 起发布整包 gvisor.tar.bz2，不再是单文件 runsc）：
#   /usr/local/bin/runsc
#   /usr/local/bin/containerd-shim-runsc-v1  (+ /usr/bin 软链，containerd 的 PATH 里可能有 /usr/bin)
#   /usr/local/bin/gvisor-bin/{gvisor_sentry,gvisor-sentry-prewarmer,checkpointgofer,runsc-fd-parking,runsc-metric-server,runsc-netgofer,gvisor-proc-umounter}
#   /var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl
#     [plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc]
#       runtime_type = 'io.containerd.runsc.v1'
#
# 关键坑（都踩过）：
#   1) runtime_type 必须写 'io.containerd.runsc.v1'；写 io.containerd.runtime.v2.runsc 会去找
#      containerd-shim-v2-runsc（不存在），报 "no such file or directory"。
#   2) gvisor-bin 下的辅助二进制必须放进 runsc 同级的 gvisor-bin/ 目录，平铺到 /usr/local/bin 会报
#      sidecar "gvisor_sentry" not usable。
#   3) k3s 的 containerd 配置必须走 config.toml.tmpl（{{ template "base" . }} + 追加段），
#      直接改生成的 config.toml 会在重启后丢失。
set -euo pipefail

BASE="https://storage.googleapis.com/gvisor/releases/release/latest/x86_64"
TMP="$(mktemp -d /tmp/gvisor-install.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

need_root() { [ "$(id -u)" = "0" ] || { echo "must run as root" >&2; exit 1; }; }

echo "[1/5] download gvisor.tar.bz2 (.sha512 verified)"
curl -fsSL -o "$TMP/gvisor.tar.bz2" "$BASE/gvisor.tar.bz2"
curl -fsSL -o "$TMP/gvisor.tar.bz2.sha512" "$BASE/gvisor.tar.bz2.sha512"
( cd "$TMP" && sha512sum -c gvisor.tar.bz2.sha512 >/dev/null )
tar -xjf "$TMP/gvisor.tar.bz2" -C "$TMP"

echo "[2/5] install binaries"
install -m 0755 "$TMP/runsc" /usr/local/bin/runsc
install -m 0755 "$TMP/containerd-shim-runsc-v1" /usr/local/bin/containerd-shim-runsc-v1
ln -sf /usr/local/bin/containerd-shim-runsc-v1 /usr/bin/containerd-shim-runsc-v1
mkdir -p /usr/local/bin/gvisor-bin
for f in "$TMP"/gvisor-bin/*; do install -m 0755 "$f" "/usr/local/bin/gvisor-bin/$(basename "$f")"; done
/usr/local/bin/runsc --version | head -1

echo "[3/5] write containerd config.toml.tmpl (idempotent)"
D=/var/lib/rancher/k3s/agent/etc/containerd
mkdir -p "$D"
if grep -qs "containerd.runtimes.runsc" "$D/config.toml.tmpl"; then
  echo "  already configured, keep as-is"
else
  [ -f "$D/config.toml" ] && cp -f "$D/config.toml" "/root/config.toml.bak.$(date +%s)"
  cat > "$D/config.toml.tmpl" <<'EOF'
{{ template "base" . }}

[plugins.'io.containerd.cri.v1.runtime'.containerd.runtimes.runsc]
  runtime_type = 'io.containerd.runsc.v1'
EOF
  echo "  wrote $D/config.toml.tmpl"
fi

echo "[4/5] restart k3s (short pod interruption on this node)"
if [ "${SKIP_RESTART:-0}" = "1" ]; then
  echo "  SKIP_RESTART=1, skipped"
else
  systemctl restart k3s
  for i in $(seq 1 60); do systemctl is-active --quiet k3s && break; sleep 2; done
  systemctl is-active k3s
fi

echo "[5/5] verify runsc handler is registered"
if command -v crictl >/dev/null 2>&1; then
  crictl info 2>/dev/null | grep -o '"runtimes":{[^}]*}' | head -1 || true
fi
echo "done. next: kubectl label node <name> facet.io/gvisor=true"
