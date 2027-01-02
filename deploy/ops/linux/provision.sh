#!/bin/bash
# 给一台云上 Linux 主机接入 Tide 运维（幂等：新装、升级、复核都是这一条）。
#
# 用法:
#   provision.sh <nodeId> <ssh-target> [services]         # 安装/升级为常驻代理
#   provision.sh --check <nodeId> <ssh-target> [services] # 只核对现状，不改机器
#
# 约定:
#   - ssh-target 形如 root@<tailnet-ip> 或 root@1.2.3.4 -p 2200（走 tailnet 最稳：公网端口常被封）
#   - 机器上只放 /opt/facet-ops/{bin,agent,state}；不写凭据以外的任何团队秘密
#   - 身份密钥只在本机 /opt/facet-ops/state/.facet/ops-agent/nodes/<nodeId>.key.pem（0600）
#
# 退出码: 0 成功/一致；1 失败；3 --check 发现漂移
set -euo pipefail

CHECK=0
if [ "${1:-}" = "--check" ]; then CHECK=1; shift; fi
NODE_ID="${1:?nodeId}"; TARGET="${2:?ssh-target}"; SERVICES="${3:-sshd,docker}"
INTERVAL="${OPS_INTERVAL_SEC:-90}"

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
BROKER="${OPS_BROKER_URL:-http://127.0.0.1:3155}"
TAILNET="${OPS_TAILNET_URL:-http://<tailnet-gateway>:3160}"
NODE_VER="${OPS_NODE_VERSION:-v26.13.0}"
# -n：ssh 默认会把 stdin 交给远端；批量循环里调用本脚本时，stdin 是循环的待办清单，被吃掉就会只处理第一台
SSH=(ssh -n -o BatchMode=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=10)
SCP=(scp -q -o BatchMode=yes -o StrictHostKeyChecking=accept-new)

render_unit() {
  sed -e "s|__NODE_ID__|$NODE_ID|g" \
      -e "s|__SERVICES__|$SERVICES|g" \
      -e "s|__TAILNET__|$TAILNET|g" \
      -e "s|__INTERVAL__|$INTERVAL|g" \
      "$HERE/facet-ops-agent.service"
}

if [ "$CHECK" = "1" ]; then
  echo "[$NODE_ID] 核对现状（不改机器）"
  tmp="$(mktemp)"; render_unit > "$tmp"
  remote="$("${SSH[@]}" "$TARGET" 'cat /etc/systemd/system/facet-ops-agent.service 2>/dev/null || true')"
  drift=0
  if [ "$remote" != "$(cat "$tmp")" ]; then
    echo "[$NODE_ID] 漂移: unit 与仓库模板不一致（机器上是 $(printf '%s' "$remote" | grep -c . || true) 行）"
    drift=1
  fi
  rm -f "$tmp"
  "${SSH[@]}" "$TARGET" "systemctl is-enabled facet-ops-agent.service 2>/dev/null | sed 's/^/  enabled=/'
    systemctl is-active facet-ops-agent.service 2>/dev/null | sed 's/^/  active=/'
    systemctl is-active facet-ops-agent.timer 2>/dev/null | sed 's/^/  legacyTimer=/'
    (grep -h OnUnitActiveSec /etc/systemd/system/facet-ops-agent.timer 2>/dev/null || true) | sed 's/^/  /'
    /opt/facet-ops/bin/node -v 2>/dev/null | sed 's/^/  node=/'"
  # 旧形态（oneshot+timer）还开着就是漂移：两套周期同时在跑，谁定义"周期"说不清
  if "${SSH[@]}" "$TARGET" 'systemctl is-active facet-ops-agent.timer' 2>/dev/null | grep -q '^active$'; then
    echo "[$NODE_ID] 漂移: 旧的 facet-ops-agent.timer 还在跑（应停用）"
    drift=1
  fi
  if [ "$drift" = "1" ]; then echo "[$NODE_ID] 结论: 需要 provision 一次"; exit 3; fi
  echo "[$NODE_ID] 结论: 与仓库模板一致"
  exit 0
fi

# 先看这台机器是不是已经有身份：有就根本不需要 token（join 只是 enroll 的前置）。
# 这一步还有一个更重要的用途：防止"换了个 nodeId 又 enroll 一次"，那等于把同一台机器
# 变成两个节点——老的从此不上报、看起来像死机，新的从零算历史。改名不等于换机器。
echo "[$NODE_ID] 1/6 检查本地身份"
REMOTE_STATE_DIR=/opt/facet-ops/state/.facet/ops-agent/nodes
HAS_STATE=$("${SSH[@]}" "$TARGET" "if [ -s $REMOTE_STATE_DIR/$NODE_ID.json ]; then echo yes; else ls $REMOTE_STATE_DIR 2>/dev/null | sed 's/\\.json\$//' | paste -sd, -; fi" | tail -1)
TOKEN=""
case "$HAS_STATE" in
  yes) echo "[$NODE_ID] 已有身份，跳过 enroll" ;;
  "")
    echo "[$NODE_ID] 1/6 签发 join token"
    for attempt in 1 2 3 4 5; do
      # curl 失败不能让 set -e 把整个脚本吞掉（那种退出没有任何输出，最难排查）
      RAW=$(curl -s -m 12 -X POST "$BROKER/api/ops/join" -H 'content-type: application/json' \
        -d "{\"nodeId\":\"$NODE_ID\",\"scopes\":[\"report\",\"diagnose\"],\"platform\":\"linux\"}" || true)
      TOKEN=$(printf '%s' "$RAW" | python3 -c 'import json,sys
try: print(json.load(sys.stdin).get("token",""))
except Exception: print("")' 2>/dev/null)
      [ -n "$TOKEN" ] && break
      echo "[$NODE_ID] join 第 $attempt 次未拿到 token，5s 后重试"; sleep 5
    done
    [ -n "$TOKEN" ] || { echo "[$NODE_ID] token 签发失败（broker 没给 token）"; exit 1; }
    ;;
  *)
    echo "[$NODE_ID] 这台机器已有别的身份: $HAS_STATE"
    echo "[$NODE_ID] 拒绝用新 nodeId 再注册（会把同一台机器拆成两个节点，老节点从此静默）"
    echo "$HAS_STATE" > "$HERE/.provision-conflict-$NODE_ID"
    exit 4
    ;;
esac

echo "[$NODE_ID] 2/6 准备目录与 node 运行时"
"${SSH[@]}" "$TARGET" "set -e
mkdir -p /opt/facet-ops/{bin,agent/scripts,agent/lib,state}
# node 官方二进制依赖 libatomic.so.1；缺它就 ENOENT 崩在启动（报错信息完全不指向根因）
if ! ldconfig -p 2>/dev/null | grep -q 'libatomic.so.1'; then
  apt-get update -qq >/dev/null 2>&1 || true
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libatomic1 >/dev/null 2>&1 || echo 'WARN: libatomic1 装不上'
fi
if [ ! -x /opt/facet-ops/bin/node ]; then
  cd /tmp
  curl -fsSL -m 240 -o /tmp/node.tar.xz https://registry.npmmirror.com/-/binary/node/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz
  tar -xJf /tmp/node.tar.xz -C /opt/facet-ops/bin --strip-components=2 node-$NODE_VER-linux-x64/bin/node
  rm -f /tmp/node.tar.xz
fi
chmod +x /opt/facet-ops/bin/node
/opt/facet-ops/bin/node -v"

echo "[$NODE_ID] 3/6 分发代理脚本"
"${SCP[@]}" "$REPO/scripts/ops-agent.mjs" "$TARGET:/opt/facet-ops/agent/scripts/ops-agent.mjs"
"${SCP[@]}" "$REPO/lib/node-identity.js" "$TARGET:/opt/facet-ops/agent/lib/node-identity.js"
# package.json 必须是合法 JSON：早先用 printf 写过字面量 \n，9 台同时崩在解析
printf '{"type":"module"}' > /tmp/facet-ops-package.json
"${SCP[@]}" /tmp/facet-ops-package.json "$TARGET:/opt/facet-ops/agent/package.json"
rm -f /tmp/facet-ops-package.json

echo "[$NODE_ID] 4/6 systemd unit（常驻）并停掉旧 timer"
tmp="$(mktemp)"; render_unit > "$tmp"
"${SCP[@]}" "$tmp" "$TARGET:/etc/systemd/system/facet-ops-agent.service"
rm -f "$tmp"
"${SSH[@]}" "$TARGET" "set -e
systemctl stop facet-ops-agent.timer 2>/dev/null || true
systemctl disable facet-ops-agent.timer 2>/dev/null || true
rm -f /etc/systemd/system/facet-ops-agent.timer
systemctl daemon-reload"

echo "[$NODE_ID] 5/6 enroll（已有身份则跳过，不换钥）"
"${SSH[@]}" "$TARGET" "set -e
if [ -s /opt/facet-ops/state/.facet/ops-agent/nodes/$NODE_ID.json ]; then
  echo '  已有本地身份，跳过 enroll'
else
  FACET_HOME=/opt/facet-ops/state /opt/facet-ops/bin/node /opt/facet-ops/agent/scripts/ops-agent.mjs enroll --url $TAILNET --token $TOKEN --node-id $NODE_ID
fi"

echo "[$NODE_ID] 6/6 启动常驻代理"
"${SSH[@]}" "$TARGET" "set -e
systemctl enable facet-ops-agent.service >/dev/null 2>&1
systemctl restart facet-ops-agent.service
sleep 6
systemctl is-active facet-ops-agent.service
journalctl -u facet-ops-agent.service -n 4 --no-pager | tail -4"
echo "[$NODE_ID] 完成"
