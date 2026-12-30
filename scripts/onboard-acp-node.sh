#!/usr/bin/env bash
# onboard-acp-node.sh — 一条命令把一台 Windows 机器接成 facet 的 doubao-acp 执行节点，并当场验收。
#
# 背景：把 Windows 机器接成 ACP 节点此前是一台机器一遍手工流程（拷 bootstrap、写参数包装、
# 停旧任务、跑 bootstrap、再看台账里节点是否 online）。每次都要重踩同样的坑：
#   - 桌面版豆包登录 ≠ CLI 登录（CLI 登录态 DPAPI 绑定机器/用户，拷目录带不过来）
#   - 只要 bash 是为了 export 几个变量，机器没有 bash 也能跑（bootstrap 会生成纯 cmd 启动器）
#   - 旧 cdp/fleet 节点不停，新节点会混在同一台机器上抢单
# 本脚本把「预检 → 下发 → 停旧 → 注册 → 验收」收敛成一条命令，check 模式只做预检不动机器。
#
# 用法：
#   scripts/onboard-acp-node.sh check   <ssh目标> [--node-id X] [--cli-path P]
#   scripts/onboard-acp-node.sh onboard <ssh目标> [--node-id X] [--root P] [--project-root P]
#                                                [--cli-path P] [--capabilities C] [--task-name T]
#
# 例：
#   scripts/onboard-acp-node.sh check xinru2-win
#   scripts/onboard-acp-node.sh onboard Administrator@100.64.0.7 --node-id win-xinru3
#
# 退出码：0 全绿；1 有阻断项（预检失败或验收未 online）；2 用法错误。
set -uo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
export LANG="${LANG:-en_US.UTF-8}"

MODE="${1:-}"; shift || true
TARGET="${1:-}"; shift || true
case "$MODE" in check|onboard) ;; *) echo "usage: $0 check|onboard <ssh-target> [options]" >&2; exit 2 ;; esac
[ -n "$TARGET" ] || { echo "missing ssh target" >&2; exit 2; }

NODE_ID="${NODE_ID:-win-$(echo "$TARGET" | sed -E 's/.*@//; s/\..*//')}"
ROOT="${ROOT:-C:/facet/root}"
PROJECT_ROOT="${PROJECT_ROOT:-C:/facet/root}"
CLI_PATH="${CLI_PATH:-C:/Users/Administrator/AppData/Local/doubao_cli/app/current/doubao.exe}" # // absolute-ok: 远端 Windows 目标机上的路径，经 ssh 展开，不在本机解析
CAPABILITIES="${CAPABILITIES:-windows,doubao-acp}"
TASK_NAME="${TASK_NAME:-facetwork}"
STORE="${FACET_WORK_STORE_URL:-postgres://fleetwork:eb85a4223981c373801533c889365abe18350698@100.64.0.2:5432/facet_work?schema=fleet}"
SPACE="${FACET_WORK_SPACE:-tide}"
_here="$(cd "$(dirname "$0")/.." && pwd)"
if [ -z "${FACET_CLI:-}" ]; then
  for c in "$_here/facet/cli/dist/facet.js" "$_here/../paas-tide-pump-wt/facet/cli/dist/facet.js"; do
    [ -f "$c" ] && FACET_CLI="$c" && break
  done
fi
FACET_CLI="${FACET_CLI:-$_here/facet/cli/dist/facet.js}"
BOOTSTRAP="${BOOTSTRAP:-$(cd "$(dirname "$0")" && pwd)/bootstrap-facet-node.ps1}"
WAIT_TICKS="${WAIT_TICKS:-60}"

while [ $# -gt 0 ]; do
  case "$1" in
    --node-id) NODE_ID="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    --project-root) PROJECT_ROOT="$2"; shift 2 ;;
    --cli-path) CLI_PATH="$2"; shift 2 ;;
    --capabilities) CAPABILITIES="$2"; shift 2 ;;
    --task-name) TASK_NAME="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

FAILED=0
ok()   { printf '  \033[32mPASS\033[0m  %s\n' "$*"; }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$*"; FAILED=1; }
warn() { printf '  \033[33mWARN\033[0m  %s\n' "$*"; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }

# 远端 PowerShell 只跑一次：把预检需要的全部事实打成 KEY=VALUE，避免多次 ssh + cmd 引号地狱。
# 远端执行 PowerShell：走 -EncodedCommand 而不是 `powershell -`。
# 原因（踩过）：`powershell -` 从 stdin 流式读脚本，脚本里一旦调用外部 exe（doubao --version），
# 子进程会继承并吞掉 stdin 上还没读的脚本，表现为"输出到第一行外部命令就断"，很难查。
remote_ps() {
  local src b64
  src=$(cat)
  b64=$(printf '%s' "$src" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n')
  local args=(-o BatchMode=yes)
  # 有些机器（如重装过的 WinServer）ssh config 里没写 IdentityFile，BatchMode 下会直接 Permission denied。
  # 用 SSH_IDENTITY 显式指定私钥，例如 SSH_IDENTITY=~/.ssh/windows-admin-control。
  if [ -n "${SSH_IDENTITY:-}" ]; then args+=(-i "${SSH_IDENTITY/#\~/$HOME}" -o IdentitiesOnly=yes); fi
  ssh "${args[@]}" "$TARGET" "powershell -NoProfile -EncodedCommand $b64" 2>&1
}

preflight() {
  step "1/3 预检 $TARGET"
  local out
  out=$(cat <<PS | remote_ps
\$cli = '$CLI_PATH'
"OS=" + ([System.Environment]::OSVersion.VersionString)
"USER=" + \$env:USERNAME
"CLI_EXISTS=" + (Test-Path \$cli)
if (Test-Path \$cli) {
  \$v = (& \$cli --version) 2>&1 | Out-String
  "CLI_VERSION=" + (\$v.Trim())
  \$a = (& \$cli auth status) 2>&1 | Out-String
  # 不靠中文正则判登录：EncodedCommand 下无控制台，exe 输出可能按 OEM 码页解码，中文会乱。
  # 用退出码判定（0=已登录），文案只作为附注。
  if (\$LASTEXITCODE -eq 0) { "CLI_AUTH=ok" } else { "CLI_AUTH=login_required" }
} else { "CLI_AUTH=missing" }
\$b = @('C:\facet\git\usr\bin\bash.exe','C:\Program Files\Git\usr\bin\bash.exe')
"BASH=" + ((\$b | Where-Object { Test-Path \$_ }) -join ',')
"ROOT_EXISTS=" + (Test-Path '$ROOT')
PS
)
  local cli_auth="" cli_ver="" bashp="" os="" usr="" cli_exists="" root_exists=""
  # 逐行按键值对解析：macOS 的 sed 在非 UTF-8 locale 下会对中文输出报 illegal byte sequence，
  # 这里只用 bash 内建拆分，避免多字节输入进 sed。
  while IFS='=' read -r k v; do
    v="${v%$'\r'}"   # Windows 侧输出是 CRLF，不剥 \r 会让 "ok" 匹配不上、空值判成非空
    case "$k" in
      CLI_AUTH) cli_auth="$v" ;;
      CLI_VERSION) cli_ver="$v" ;;
      BASH) bashp="$v" ;;
      OS) os="$v" ;;
      USER) usr="$v" ;;
      CLI_EXISTS) cli_exists="$v" ;;
      ROOT_EXISTS) root_exists="$v" ;;
    esac
  done <<< "$out"
  printf '    OS=%s USER=%s CLI_EXISTS=%s ROOT_EXISTS=%s\n' "$os" "$usr" "$cli_exists" "$root_exists"

  [ -n "$cli_ver" ] || cli_ver="(未返回)"
  case "$cli_auth" in
    ok) ok "doubao CLI 已安装且已登录：$cli_ver" ;;
    login_required) bad "doubao CLI 在但未登录：需在目标机 RDP 会话里扫码（schtasks /it + doubao login --qr=png），拷目录带不过来登录态" ;;
    missing) bad "目标机没有 doubao CLI（$CLI_PATH）；桌面版豆包登录不算 CLI 登录" ;;
    *) bad "CLI 状态未知：$cli_auth" ;;
  esac
  if [ -n "$bashp" ]; then ok "有 bash：$bashp"; else warn "无 bash —— 不影响，bootstrap 会生成纯 cmd 启动器（bash 只用来 export 变量）"; fi
}

stop_legacy() {
  step "2/4 停掉同机旧节点，避免与新节点抢单"
  cat <<PS | remote_ps
Get-ScheduledTask | Where-Object { \$_.TaskName -match 'facet' -and \$_.TaskName -ne '__TASK__' } | ForEach-Object { "STOP_TASK " + \$_.TaskName; Stop-ScheduledTask -TaskName \$_.TaskName -ErrorAction SilentlyContinue; Disable-ScheduledTask -TaskName \$_.TaskName -ErrorAction SilentlyContinue | Out-Null }
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { \$_.CommandLine -match 'facet\.js' -and \$_.CommandLine -match 'fleet node|work up' -and \$_.CommandLine -notmatch '__NODE__' } | ForEach-Object { "KILL " + \$_.ProcessId; Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }
"LEGACY_DONE"
PS
}

register() {
  step "3/4 下发 bootstrap 并注册成 $NODE_ID"
  local payload
  payload=$(base64 < "$BOOTSTRAP" | tr -d '\n')
  cat <<PS | remote_ps
New-Item -ItemType Directory -Force -Path 'C:\facet','C:\temp' | Out-Null
\$b=[Convert]::FromBase64String('__PAYLOAD__')
[IO.File]::WriteAllBytes('C:\facet\bootstrap-facet-node.ps1', \$b)
"WROTE_BOOTSTRAP=" + (Get-Item 'C:\facet\bootstrap-facet-node.ps1').Length
PS
  local cli_bin
  cli_bin=$(printf '%s' "$CLI_PATH" | sed 's|/app/current/doubao.exe||')
  cat <<PS | remote_ps
\$facetDist = '__ROOT__/facet-app/node_modules/@finddatatechnology/facet/dist/facet.js'
\$a = @(
  '-NoProfile','-ExecutionPolicy','Bypass','-File','C:\facet\bootstrap-facet-node.ps1',
  '-Store','__STORE__',
  '-NodeId','__NODE__',
  '-Root','__ROOT__',
  '-Projects','{"facet":"__PROJ__"}',
  '-Capabilities','__CAPS__',
  '-AcpCommand','__CLI__',
  '-IntervalMs','30000',
  '-TaskName','__TASK__'
)
if (Test-Path \$facetDist) { \$a += @('-FacetDist', \$facetDist) }
New-Item -ItemType Directory -Force -Path '__ROOT__' | Out-Null
\$line = '& ' + ((\$a | ForEach-Object { "'" + \$_ + "'" }) -join ' ')
Set-Content -Path 'C:\temp\run-bootstrap.ps1' -Value \$line -Encoding UTF8
\$p = Start-Process powershell -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File C:\temp\run-bootstrap.ps1') -Wait -PassThru -NoNewWindow -RedirectStandardOutput 'C:\temp\bootstrap-out.txt' -RedirectStandardError 'C:\temp\bootstrap-err.txt'
"BOOTSTRAP_EXIT=" + \$p.ExitCode
(Get-Content 'C:\temp\bootstrap-out.txt' -Tail 12) -join ' | '
PS
}

verify_ledger() {
  step "4/4 台账验收：$NODE_ID 必须 online 且心跳是新的（不看残留心跳）"
  local i st hb age
  for i in $(seq 1 "$WAIT_TICKS"); do
    st=$(node -e '
      const fs=require("fs");
      const [id]=process.argv.slice(1);
      let raw="";try{raw=fs.readFileSync(0,"utf8")}catch(e){}
      const m=raw.match(/\{"ok".*\}\s*$/m)||raw.match(/\{.*"nodes".*\}/);
      if(!m){console.log("noread");process.exit(0)}
      let j;try{j=JSON.parse(m[0])}catch(e){console.log("noparse");process.exit(0)}
      const n=(j.nodes||[]).find(x=>x.nodeId===id);
      if(!n){console.log("absent");process.exit(0)}
      console.log(n.status+" "+n.heartbeatAt+" "+((n.capabilities||[]).includes("doubao-acp")?"acp":"noacp"));
    ' "$NODE_ID" <<< "$(node "$FACET_CLI" work nodes --space "$SPACE" 2>/dev/null)")
    set -- $st
    case "${1:-}" in
      absent) printf '    第 %ss：台账里还没有 %s\n' "$((i*5))" "$NODE_ID" ;;
      noread|noparse) printf '    第 %ss：台账读不出来\n' "$((i*5))" ;;
      *)
        age=$(( ($(date +%s) * 1000 - ${2:-0}) / 1000 ))
        if [ "${1}" = "online" ] && [ "${3}" = "acp" ] && [ "$age" -le 90 ]; then
          ok "$NODE_ID online，心跳 ${age}s 前，能力含 doubao-acp —— 已可领 ACP 单"
          return 0
        fi
        printf '    第 %ss：status=%s 心跳=%ss 能力=%s\n' "$((i*5))" "${1}" "$age" "${3}"
        ;;
    esac
    sleep 5
  done
  bad "验收没过：$NODE_ID 未在 90s 内心跳；看远端 C:\temp\bootstrap-out.txt 与 bootstrap-err.txt"
  return 1
}

case "$MODE" in
  check)
    preflight
    step "台账现状（只读）"
    node "$FACET_CLI" work nodes --space "$SPACE" 2>&1 | sed 's/^/    /' || bad "台账读不出来"
    ;;
  onboard)
    preflight
    [ "$FAILED" = 0 ] || { echo; echo "预检有阻断项，先解决再 onboard（尤其 CLI 登录）" >&2; exit 1; }
    stop_legacy
    register
    verify_ledger || FAILED=1
    ;;
esac

echo
if [ "$FAILED" = 0 ]; then echo "结果：全绿"; else echo "结果：有阻断项（见上）"; fi
exit "$FAILED"
