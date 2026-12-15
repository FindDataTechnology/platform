#!/usr/bin/env bash
# edge-join.sh — 把第二台机器接成「同一份 edge 入口」（幂等）。
#
# WHY（2026-12-14 00:58 全站 000）
# ------------------------------
# 全站域名只解析到一台入口机，那台机器上的 Caddy 一失联，lex/wire/mcp/wanxing/
# craw/facet 全部消失。修法不是「再手搓一套配置」，而是第二台机跑**同一份**
# edge/Caddyfile + edge/routes（真源仍是 fd-infra-deploy/edge/，写路径仍是
# tools/edge_caddyfile.sh）。
#
# 本脚本只做「把现役那份装到新机器上」这一件事，且每一步都可以重跑：
#   1. 前置检查（ssh / sudo / 443 没被别人占）
#   2. Caddy 二进制（已有就不动；缺了优先 --caddy-from 现役机拷同版本，否则走官方 apt 源）
#   3. 装 edge/Caddyfile + edge/routes/*.caddy（先 validate，再备份旧文件）
#   4. systemctl enable --now caddy（已在跑就 reload）
#   5. 可选 --certs-from：同步 ACME 数据目录，让新机立刻能用同一批域名应答 TLS
#   6. 本机自检：curl --resolve 127.0.0.1 拿该域名状态码，并按 200/502/000 分诊
#
# USAGE
#   edge/edge-join.sh <ssh-host> [--caddy-from <host>] [--certs-from <host>]
#                                 [--check-domain <domain>] [--skip-install]
#
# 例：
#   edge/edge-join.sh cheap2 --certs-from cheap1 --check-domain craw.finddatatech.cloud
#
# 退出码：0 已接上并在本机 200；1 接上了但本机自检不是 200（打印车道）；
#         2 前置不满足，什么都没改。
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
COPY="$REPO/edge/Caddyfile"
ROUTES="$REPO/edge/routes"

HOST=""; CADDY_FROM=""; CERTS_FROM=""; CHECK_DOMAIN="craw.finddatatech.cloud"; SKIP_INSTALL=0
while [ $# -gt 0 ]; do
  case "$1" in
    --caddy-from) CADDY_FROM="${2:?--caddy-from needs a host}"; shift 2 ;;
    --certs-from) CERTS_FROM="${2:?--certs-from needs a host}"; shift 2 ;;
    --check-domain) CHECK_DOMAIN="${2:?--check-domain needs a domain}"; shift 2 ;;
    --skip-install) SKIP_INSTALL=1; shift ;;
    -h|--help) sed -n '1,30p' "$0"; exit 0 ;;
    -*) echo "unknown flag: $1" >&2; exit 2 ;;
    *) HOST="$1"; shift ;;
  esac
done

say() { printf '[edge-join] %s\n' "$*"; }
die() { printf '✗ [edge-join] %s\n' "$*" >&2; exit 2; }
[ -n "$HOST" ] || die "usage: edge/edge-join.sh <ssh-host> [--caddy-from <host>] [--certs-from <host>] [--check-domain <domain>]"
[ -f "$COPY" ] || die "no edge/Caddyfile in $REPO — this script installs the repo copy, it does not invent one"

SSH=(ssh -o ConnectTimeout=20)
rsh() { "${SSH[@]}" "$HOST" "$@"; }
rsudo() { "${SSH[@]}" "$HOST" "sudo -n bash -lc $(printf '%q' "$*")"; }

# ── 1. 前置 ────────────────────────────────────────────────────────────
rsh true 2>/dev/null || die "$HOST: ssh 不通（先确认别名/密钥；入口机的 ssh 不通时不要改 DNS）"
rsudo true 2>/dev/null || die "$HOST: sudo -n 不通（本脚本不交互提权；配好 NOPASSWD 或手动装）"
say "前置 ok：$(rsh 'uname -sr' 2>/dev/null)"

# Caddyfile 所有站点都绑 :8080（TLS 由前置雷池终止），抢占检测必须看 :8080；
# 查 :443 会在「:8080 已被占用」这种真实形态下静默放过，装完才发现 Caddy 起不来。
if rsh "ss -ltn '( sport = :8080 )' 2>/dev/null | grep -q LISTEN" && ! rsh "command -v caddy >/dev/null"; then
  die "$HOST: :8080 已被别的进程占用且本机没有 caddy —— 先摘掉那个监听，不要装完才发现 Caddy 抢不到端口"
fi

# ── 2. Caddy 二进制 ────────────────────────────────────────────────────
if rsh "command -v caddy >/dev/null"; then
  say "caddy 已在位：$(rsh 'caddy version 2>/dev/null | head -1')"
elif [ -n "$CADDY_FROM" ] && [ "$SKIP_INSTALL" -eq 0 ]; then
  say "从 $CADDY_FROM 拷 caddy 二进制（同版本优先，避免两台行为不一致）"
  CADDY_SRC="$("${SSH[@]}" "$CADDY_FROM" 'command -v caddy' 2>/dev/null || true)"
  [ -n "$CADDY_SRC" ] || die "$CADDY_FROM: 找不到 caddy 二进制，--caddy-from 无从拷起（改用官方 apt 源安装）"
  "${SSH[@]}" "$CADDY_FROM" "cat '$CADDY_SRC'" | rsudo "cat > '$CADDY_SRC' && chmod 755 '$CADDY_SRC'"
  rsh "command -v caddy >/dev/null" || die "$HOST: 二进制拷过去了但不能执行——检查 glibc/架构是否同族"
  # 只拷二进制的新机没有 caddy 用户 / 数据目录 / systemd unit（这些是 apt 包装的），
  # 缺了第 4 步 systemctl start 必失败；按 apt 包的形状补齐，已有的不动。
  rsudo "id -u caddy >/dev/null 2>&1 || { groupadd --system caddy 2>/dev/null || true; useradd --system --gid caddy --home-dir /var/lib/caddy --create-home --shell /usr/sbin/nologin caddy; }"
  rsudo "mkdir -p /etc/caddy /var/lib/caddy && chown caddy:caddy /var/lib/caddy"
  if ! rsh "test -f /lib/systemd/system/caddy.service || test -f /etc/systemd/system/caddy.service"; then
    UNIT_TMP="$(mktemp)"
    if "${SSH[@]}" "$CADDY_FROM" "cat /lib/systemd/system/caddy.service 2>/dev/null || cat /etc/systemd/system/caddy.service 2>/dev/null" > "$UNIT_TMP" 2>/dev/null && [ -s "$UNIT_TMP" ]; then
      scp -q "$UNIT_TMP" "$HOST:/tmp/caddy.service.edge-join" && rsudo "install -m 644 /tmp/caddy.service.edge-join /etc/systemd/system/caddy.service && systemctl daemon-reload"
      say "systemd unit 已从 $CADDY_FROM 装上（目标机原本没有）"
    else
      rm -f "$UNIT_TMP"
      die "$HOST: 目标机没有 caddy.service，$CADDY_FROM 上也取不到——先在该机 apt 装一次 caddy，或手动放 unit"
    fi
    rm -f "$UNIT_TMP"
  fi
elif [ "$SKIP_INSTALL" -eq 0 ]; then
  # 没有现役机可拷时唯一的安全路径是官方源安装；装完仍要 caddy version 可见，
  # 否则后面的 validate 会在半装状态下跑。
  say "caddy 不在位，走官方 apt 源安装（需要目标机出网）"
  rsudo "export DEBIAN_FRONTEND=noninteractive; apt-get update -qq && apt-get install -y -qq debian-keyring debian-archive-keyring apt-transport-https curl gpg" \
    || die "$HOST: apt 前置包安装失败（离线机请改用 --caddy-from <现役入口机>）"
  rsudo "curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg && curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list && apt-get update -qq && apt-get install -y -qq caddy" \
    || die "$HOST: caddy 安装失败（离线机请改用 --caddy-from <现役入口机>）"
  rsh "command -v caddy >/dev/null" || die "$HOST: 安装脚本退出 0 但 caddy 仍不可执行"
else
  die "$HOST: 没有 caddy 且指定了 --skip-install —— 先装 2.x，或去掉 --skip-install"
fi

# ── 3. 装同一份配置（先 validate，再备份替换）──────────────────────────
if [ "$SKIP_INSTALL" -eq 0 ]; then
  scp -q "$COPY" "$HOST:/tmp/Caddyfile.edge-join" || die "$HOST: scp Caddyfile 失败"
  rsudo "caddy validate --config /tmp/Caddyfile.edge-join --adapter caddyfile >/dev/null" \
    || die "$HOST: 新 Caddyfile validate 失败——什么都没装"
  rsudo "mkdir -p /etc/caddy/edge"
  rsudo "if [ -f /etc/caddy/Caddyfile ]; then cp /etc/caddy/Caddyfile /etc/caddy/Caddyfile.bak-\$(date +%Y%m%d-%H%M%S); fi; install -m 644 /tmp/Caddyfile.edge-join /etc/caddy/Caddyfile"
  if [ -d "$ROUTES" ]; then
    for f in "$ROUTES"/*.caddy; do
      [ -e "$f" ] || continue
      scp -q "$f" "$HOST:/tmp/$(basename "$f")" || die "$HOST: scp $(basename "$f") 失败"
      rsudo "install -m 644 /tmp/$(basename "$f") /etc/caddy/edge/$(basename "$f")"
    done
    say "装了 $(ls -1 "$ROUTES"/*.caddy 2>/dev/null | wc -l | tr -d ' ') 条 route 片段"
  fi
  say "配置已安装（旧文件留 .bak-*）"
fi

# ── 4. 起服务（已在跑就 reload，不重启）───────────────────────────────
rsudo "systemctl enable caddy >/dev/null 2>&1 || true"
if rsh "systemctl is-active caddy >/dev/null 2>&1"; then
  rsudo "caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null && caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile" \
    || rsudo "systemctl restart caddy"
  say "caddy 已 reload"
else
  rsudo "systemctl start caddy"
  say "caddy 已启动"
fi
rsh "systemctl is-active caddy >/dev/null 2>&1" || die "$HOST: caddy 起不来（journalctl -u caddy -n 50）"

# ── 5. 证书：首次上线从现役机同步 ACME 数据目录 ────────────────────────
if [ -n "$CERTS_FROM" ]; then
  say "从 $CERTS_FROM 同步 ACME 数据目录（同一批域名的证书直接复用，不等 DNS 指过来）"
  "${SSH[@]}" "$CERTS_FROM" "sudo -n tar -C /var/lib/caddy/.local/share/caddy -cf - . 2>/dev/null" \
    | rsudo "mkdir -p /var/lib/caddy/.local/share/caddy && tar -C /var/lib/caddy/.local/share/caddy -xf - && chown -R caddy:caddy /var/lib/caddy/.local/share/caddy"
  rsudo "systemctl reload caddy || systemctl restart caddy"
  say "证书已同步并 reload"
fi

# ── 6. 本机自检（不经过 DNS，127.0.0.1:443 验本机整链：前置 TLS/WAF → Caddy :8080）────
CODE="$(rsh "curl -sk -o /dev/null -w '%{http_code}' --max-time 8 --resolve '$CHECK_DOMAIN:443:127.0.0.1' 'https://$CHECK_DOMAIN/'" 2>/dev/null || echo 000)"
case "$CODE" in
  200)
    say "✓ 本机自检 200：$CHECK_DOMAIN 在 $HOST 上已可直接服务"
    say "  下一步：DNS 加这台机的 A 记录（见 docs/runbooks/edge-failover.md §四），再跑"
    say "  EDGE_HOSTS=\"<现役> $HOST\" tools/edge_caddyfile.sh check"
    exit 0
    ;;
  502|503|504)
    say "✗ 本机自检 $CODE（backend）：Caddy 活着，但这台机到上游的链路没通——先查 reverse_proxy 上游"
    exit 1
    ;;
  000)
    say "✗ 本机自检 000（entry-unreachable）：本机 443 无应答"
    say "  Caddyfile 全绑 :8080（auto_https off），443 由前置 WAF/TLS 终止——查 WAF、证书、WAF→127.0.0.1:8080 转发"
    exit 1
    ;;
  *)
    say "✗ 本机自检 $CODE（other）：既不是入口不可达也不是后端 502——查该域名的站点块/证书"
    exit 1
    ;;
esac
