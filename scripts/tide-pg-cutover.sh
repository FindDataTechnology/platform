#!/bin/bash
# Tide 台账切流：本地 PG(5432, chengsishi) → 共享 PG(15432, role=tide)。
#
# 本脚本只落地「配置与常驻隧道」，不重启正在跑的泵（泵在长任务里，打断代价高）。
# 生效时机：
#   · 共享 PG 的 SSH 隧道（127.0.0.1:15432 → cheap-8 → ClusterIP 10.43.52.25:5432）
#     由 launchd 常驻（cloud.finddata.fd-shared-pg-pf），掉线自动拉起。
#   · tide-dispatch launchd plist 里的 TIDE_PG_* 改成共享 PG；**正在运行的泵进程
#     继承的是旧环境**，要等下次 launchctl bootout/bootstrap（泵重启）才吃到新配置。
#     重启命令见脚本末尾「重载」段。
#
# 凭据：密码只从 ~/.config/fd-shared-pg/roles.env 的 TIDE_PG_URI 解析，
# 不写进仓库、日志或交付报告；生成的本机 plist 是用户目录私有文件。
#
# 用法：
#   bash scripts/tide-pg-cutover.sh --install-pf        # 装常驻 SSH 隧道
#   bash scripts/tide-pg-cutover.sh --render-dispatch   # 重写 dispatch plist 指向共享 PG
#   bash scripts/tide-pg-cutover.sh --all               # 上面两步（不重载泵）

set -u
export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin

REPO_ROOT=$(cd "$(dirname "$0")/.." && pwd)
AGENT_DIR="$HOME/Library/LaunchAgents"
ROLES_ENV="$HOME/.config/fd-shared-pg/roles.env"
PF_LABEL="cloud.finddata.fd-shared-pg-pf"
DISPATCH_LABEL="cloud.finddata.tide-dispatch"

die() { echo "tide-pg-cutover: $*" >&2; exit 1; }

[ -f "$ROLES_ENV" ] || die "缺 $ROLES_ENV（共享 PG 角色凭据）"
# shellcheck disable=SC1090
. "$ROLES_ENV"
[ -n "${TIDE_PG_URI:-}" ] || die "roles.env 缺 TIDE_PG_URI"

# 从 TIDE_PG_URI 解析 host/port/db/user/pass（不回显密码）。
parse_uri() {
  local uri="$1"
  local rest="${uri#postgresql://}"
  local auth="${rest%%@*}"; local hostpart="${rest#*@}"
  TIDE_PG_USER="${auth%%:*}"
  TIDE_PG_PASSWORD="${auth#*:}"
  [ "$TIDE_PG_PASSWORD" = "$TIDE_PG_USER" ] && TIDE_PG_PASSWORD=""
  TIDE_PG_HOST="${hostpart%%:*}"
  local portdb="${hostpart#*:}"
  TIDE_PG_PORT="${portdb%%/*}"
  TIDE_PG_DATABASE="${portdb#*/}"
}
parse_uri "$TIDE_PG_URI"

install_pf() {
  mkdir -p "$AGENT_DIR"
  cp "$REPO_ROOT/scripts/launchd/${PF_LABEL}.plist" "$AGENT_DIR/${PF_LABEL}.plist"
  launchctl bootout "gui/$(id -u)/$PF_LABEL" 2>/dev/null || true
  launchctl bootstrap "gui/$(id -u)" "$AGENT_DIR/${PF_LABEL}.plist"
  echo "已安装常驻 SSH 隧道: $PF_LABEL (127.0.0.1:15432 -> 10.43.52.25:5432)"
}

render_dispatch() {
  # 保留现有 dispatch plist 的业务环境，只把 TIDE_PG_* 指向共享 PG。
  # 这里按固定模板重写（与现有 plist 字段一一对应），密码由 TIDE_PG_PASSWORD 注入。
  local plist="$AGENT_DIR/${DISPATCH_LABEL}.plist"
  # 本机 launchd 部署事实：随 HOME 渲染，不在源码硬编码 /Users 绝对路径。
  local facet_dir="$HOME/.facet"
  local tide_launch="$HOME/finddata/paas-tide-pump-wt/scripts/tide-launch.sh"
  cat > "$plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>EnvironmentVariables</key>
	<dict>
		<key>ACP_STARTUP_TIMEOUT_MS</key><string>90000</string>
		<key>FACET_BROWSER_BASE_URL</key><string>http://127.0.0.1:3155</string>
		<key>FACET_BROWSER_OWNER</key><string>owner@local</string>
		<key>FACET_EVIDENCE_DIR</key><string>${facet_dir}/evidence</string>
		<key>FACET_LLM_KEY_PATH</key><string>${facet_dir}/llm-key.json</string>
		<key>HOME</key><string>${HOME}</string>
		<key>LLM_DEFAULT_STORE</key><string>${facet_dir}/llm-default.json</string>
		<key>LLM_PROVIDERS_STORE</key><string>${facet_dir}/llm-providers.json</string>
		<key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
		<key>PLATFORM_DATA_DIR</key><string>${facet_dir}/data</string>
		<key>TIDE_PG_DATABASE</key><string>${TIDE_PG_DATABASE}</string>
		<key>TIDE_PG_HOST</key><string>${TIDE_PG_HOST}</string>
		<key>TIDE_PG_PASSWORD</key><string>${TIDE_PG_PASSWORD}</string>
		<key>TIDE_PG_PORT</key><string>${TIDE_PG_PORT}</string>
		<key>TIDE_PG_USER</key><string>${TIDE_PG_USER}</string>
		<key>TIDE_SESSION_MAX_LIVE</key><string>${TIDE_SESSION_MAX_LIVE:-${TIDE_SLOT_TARGET:-18}}</string>
		<key>TIDE_SESSION_MAX_PER_HOUR</key><string>400</string>
		<key>TIDE_SLOT_TARGET</key><string>${TIDE_SLOT_TARGET:-18}</string>
	</dict>
	<key>KeepAlive</key><true/>
	<key>Label</key><string>${DISPATCH_LABEL}</string>
	<key>ProgramArguments</key>
	<array>
		<string>/bin/bash</string>
		<string>${tide_launch}</string>
	</array>
	<key>RunAtLoad</key><true/>
	<key>SoftResourceLimits</key>
	<dict><key>NumberOfFiles</key><integer>65536</integer></dict>
	<key>StandardErrorPath</key><string>/tmp/tide-dispatch.err.log</string>
	<key>StandardOutPath</key><string>/tmp/tide-dispatch.log</string>
	<key>ThrottleInterval</key><integer>60</integer>
</dict>
</plist>
PLIST
  chmod 600 "$plist"
  echo "已重写 $plist -> 共享 PG ${TIDE_PG_HOST}:${TIDE_PG_PORT}/${TIDE_PG_DATABASE} (user=${TIDE_PG_USER})"
  echo "注意：正在运行的泵仍是旧环境；重载才生效（见下）。"
}

case "${1:---all}" in
  --install-pf) install_pf ;;
  --render-dispatch) render_dispatch ;;
  --all) install_pf; render_dispatch ;;
  *) die "未知参数: $1" ;;
esac

cat <<'NOTE'

重载（泵切到共享 PG 才生效；选泵空闲窗口执行，会重启派发循环）：
  launchctl bootout "gui/$(id -u)/cloud.finddata.tide-dispatch"
  launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/cloud.finddata.tide-dispatch.plist"

隧道自检：
  nc -z 127.0.0.1 15432 && echo pf-open
NOTE
