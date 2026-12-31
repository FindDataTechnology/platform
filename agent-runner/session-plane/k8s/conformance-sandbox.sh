#!/usr/bin/env bash
# 集群侧沙箱一致性验收：在指定 gVisor 节点上各起一个会话沙箱 Pod，逐项断言
#   1) 沙箱内 kernel 指纹是 gVisor（RuntimeClass 真生效，不是 crun 兜底）
#   2) 直连公网被 NetworkPolicy 拦（默认拒绝）
#   3) 走 egress-proxy:3128 放通
#   4) Pod 内没有 SA token（凭证不进沙箱）
#
# 用法：
#   bash conformance-sandbox.sh                        # 在全部 facet.io/gvisor=true 节点各起一个探针
#   NODES="<node-1> <node-2>" bash conformance-sandbox.sh
#   IMAGE=... KEEP=1 bash conformance-sandbox.sh        # 保留 Pod 供排查
#
# 退出码：全绿 0，任一断言失败 1。
set -euo pipefail

NS="${NS:-fd-prod}"
IMAGE="${IMAGE:-alpine:3.20}"
KUBECTL="${KUBECTL:-kubectl --context cheap}"

if [ -z "${NODES:-}" ]; then
  NODES=$($KUBECTL get nodes -l facet.io/gvisor=true --no-headers -o custom-columns=:'.metadata.name')
fi
[ -n "$NODES" ] || { echo "没有 facet.io/gvisor=true 的节点" >&2; exit 1; }

created=()
cleanup() {
  if [ "${KEEP:-0}" != "1" ] && [ ${#created[@]} -gt 0 ]; then
    $KUBECTL -n "$NS" delete pod "${created[@]}" --ignore-not-found >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

fail=0
printf "%-24s %-14s %-16s %-14s %-10s\n" "POD" "NODE" "KERNEL" "直连公网" "SA-TOKEN"

for n in $NODES; do
  p="sess-conf-${n}"
  created+=("$p")
  cat <<EOF | $KUBECTL apply -f - >/dev/null
apiVersion: v1
kind: Pod
metadata:
  name: $p
  namespace: $NS
  labels: { facet.io/plane: session-sandbox, facet.io/session: "conf-$n", facet.io/user: conformance, facet.io/harness: claude-code }
spec:
  runtimeClassName: gvisor
  restartPolicy: Never
  automountServiceAccountToken: false
  nodeSelector: { facet.io/gvisor: "true" }
  affinity:
    nodeAffinity:
      requiredDuringSchedulingIgnoredDuringExecution:
        nodeSelectorTerms:
          - matchExpressions:
              - { key: kubernetes.io/hostname, operator: In, values: ["$n"] }
  securityContext: { runAsNonRoot: true, runAsUser: 10001, seccompProfile: { type: RuntimeDefault } }
  containers:
    - name: harness-runner
      image: $IMAGE
      command: ["/bin/sh","-c","sleep 1800"]
      env:
        - { name: HTTP_PROXY, value: "http://egress-proxy.$NS.svc.cluster.local:3128" }
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        runAsNonRoot: true
        runAsUser: 10001
        capabilities: { drop: ["ALL"] }
      volumeMounts: [{ name: tmp, mountPath: /tmp }]
  volumes: [{ name: tmp, emptyDir: { sizeLimit: 1Gi } }]
EOF
done

# 等全部就绪（最多 150s）
deadline=$(( $(date +%s) + 150 ))
while :; do
  ready=$($KUBECTL -n "$NS" get pod "${created[@]}" --no-headers 2>/dev/null | awk '$2=="Running"||$3=="Running"' | wc -l | tr -d ' ')
  [ "$ready" = "${#created[@]}" ] && break
  [ "$(date +%s)" -lt "$deadline" ] || { echo "超时：只有 $ready/${#created[@]} 个 Pod 就绪" >&2; fail=1; break; }
  sleep 3
done

for p in "${created[@]}"; do
  ex() { $KUBECTL -n "$NS" exec "$p" -c harness-runner -- "$@" 2>&1; }
  kv=$(ex cat /proc/version | head -1)
  case "$kv" in
    *gvisor*) kernel="gVisor" ;;
    *) kernel="host($(echo "$kv" | cut -c1-20))"; fail=1 ;;
  esac
  deny=$(ex sh -c 'nc -w 3 1.1.1.1 443 </dev/null; echo $?' | tail -1)
  [ "$deny" = "1" ] && deny_s="拦住($deny)" || { deny_s="放通($deny)"; fail=1; }
  allow=$(ex sh -c 'nc -w 3 egress-proxy 3128 </dev/null; echo $?' | tail -1)
  [ "$allow" = "0" ] && allow_s="通($allow)" || { allow_s="不通($allow)"; fail=1; }
  sa=$(ex sh -c 'test -e /var/run/secrets/kubernetes.io/serviceaccount/token && echo present || echo absent' | tail -1)
  [ "$sa" = "absent" ] && sa_s="absent" || { sa_s="$sa"; fail=1; }
  printf "%-24s %-14s %-16s %-14s %-10s\n" "$p" "$(echo "$p" | sed 's/sess-conf-//')" \
    "$kernel" "直连:$deny_s 代理:$allow_s" "$sa_s"
done

[ "$fail" = "0" ] && echo "✅ 全部断言通过" || echo "❌ 存在未通过断言"
exit "$fail"
