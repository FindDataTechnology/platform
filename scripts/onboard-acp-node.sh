#!/usr/bin/env bash
# onboard-acp-node.sh — 一条命令把一台 Windows 机器接成 facet 的 doubao-acp 执行节点，并当场验收。
#
# 这条路此前是"一台机器一遍手工流程"：拷 bootstrap、写参数包装、停旧任务、跑 bootstrap、再看台账。
# 每接一台都要重踩同一批坑，本脚本把它们固化下来：
#   1) 远端 PowerShell 用 -EncodedCommand 下发。用 `powershell -` 时它是从 stdin 流式读脚本的，
#      脚本里一旦调用外部 exe（doubao --version），子进程会继承并吞掉还没读的脚本，
#      现象是"输出断在第一条外部命令"，极难查。
#   2) Windows 侧输出是 CRLF，解析前必须剥 \r，否则 "ok" 匹配不上、空串被判成非空。
#   3) 重装过的机器 ssh config 里常没有 IdentityFile，BatchMode 下直接 Permission denied，
#      用 SSH_IDENTITY 显式给私钥。
#   4) bootstrap 参数是占位符拼出来的，替换必须在本地做；漏替换会让真正的 facetwork
#      被当成"旧节点"禁用，新任务名变成 '__TASK__'，节点起来就死而台账还留着心跳。
#   5) 验收不能只看"台账里有这个 nodeId"：要求 online + 带 doubao-acp + 心跳 ≤ HB_MAX_AGE 秒。
#
# 用法：
#   scripts/onboard-acp-node.sh check   <ssh目标> [--node-id X] [--root P] [--cli-path P]
#   scripts/onboard-acp-node.sh onboard <ssh目标> [--node-id X] [--root P] [--project-root P]
#                                                [--cli-path P] [--capabilities C] [--task-name T]
#                                                [--git-delivery 0|1] [--git-remote origin] [--git-base-ref main]
#
# 环境变量：SSH_IDENTITY / FACET_WORK_STORE_URL / FACET_CLI / BOOTSTRAP / HB_MAX_AGE / WAIT_TICKS
# 退出码：0 全绿；1 有阻断项；2 用法错误。
set -uo pipefail
export LC_ALL="${LC_ALL:-en_US.UTF-8}"
export LANG="${LANG:-en_US.UTF-8}"

MODE="${1:-}"; shift || true
TARGET="${1:-}"; shift || true
case "$MODE" in check|onboard) ;; *) echo "usage: $0 check|onboard <ssh-target> [options]" >&2; exit 2 ;; esac
[ -n "$TARGET" ] || { echo "missing ssh target" >&2; exit 2; }

NODE_ID="win-$(echo "$TARGET" | sed -E 's/.*@//; s/\..*//')"
ROOT="C:/facet/root"
PROJECT_ROOT="C:/facet/root"
CLI_PATH="C:/Users/Administrator/AppData/Local/doubao_cli/app/current/doubao.exe" # // absolute-ok: Windows 目标机固定 CLI 路径（仅目标端使用）
CAPABILITIES="windows,doubao-acp"
TASK_NAME="facetwork"
GIT_DELIVERY="0"   # 1 才让节点在会话结束后提交并把 facet-work/<task> 推到项目 origin
GIT_REMOTE=""      # 配合 --git-delivery 1：项目目录里的 remote 名（默认 origin）
GIT_BASE_REF=""    # 配合 --git-delivery 1：基线分支（默认 main）
# 工作台账连接串含凭据且指向内网主机，只能由环境变量给出（公开快照不得带默认值）。
STORE="${FACET_WORK_STORE_URL:-}"
if [ -z "$STORE" ]; then
  echo "missing FACET_WORK_STORE_URL (postgres://<user>:<password>@<pg-host>:5432/facet_work?schema=fleet)" >&2
  exit 2
fi
SPACE="${FACET_WORK_SPACE:-tide}"
HB_MAX_AGE="${HB_MAX_AGE:-45}"
WAIT_TICKS="${WAIT_TICKS:-12}"

_here="$(cd "$(dirname "$0")/.." && pwd)"
if [ -z "${FACET_CLI:-}" ]; then
  for c in "$_here/facet/cli/dist/facet.js" "$_here/../paas-tide-pump-wt/facet/cli/dist/facet.js"; do
    [ -f "$c" ] && FACET_CLI="$c" && break
  done
fi
FACET_CLI="${FACET_CLI:-$_here/facet/cli/dist/facet.js}"
BOOTSTRAP="${BOOTSTRAP:-$_here/scripts/bootstrap-facet-node.ps1}"

while [ $# -gt 0 ]; do
  case "$1" in
    --node-id) NODE_ID="$2"; shift 2 ;;
    --root) ROOT="$2"; shift 2 ;;
    --project-root) PROJECT_ROOT="$2"; shift 2 ;;
    --cli-path) CLI_PATH="$2"; shift 2 ;;
    --capabilities) CAPABILITIES="$2"; shift 2 ;;
    --task-name) TASK_NAME="$2"; shift 2 ;;
    --git-delivery) GIT_DELIVERY="$2"; shift 2 ;;
    --git-remote) GIT_REMOTE="$2"; shift 2 ;;
    --git-base-ref) GIT_BASE_REF="$2"; shift 2 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

FAILED=0
ok()   { printf '  \033[32mPASS\033[0m  %s\n' "$*"; }
bad()  { printf '  \033[31mFAIL\033[0m  %s\n' "$*"; FAILED=1; }
warn() { printf '  \033[33mWARN\033[0m  %s\n' "$*"; }
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
noise() { grep -Ev '^(#< CLIXML|<Objs|$)' || true; }

remote_ps() {
  local src b64 args=(-o BatchMode=yes)
  src=$(cat)
  b64=$(printf '%s' "$src" | iconv -f UTF-8 -t UTF-16LE | base64 | tr -d '\n')
  if [ -n "${SSH_IDENTITY:-}" ]; then args+=(-i "${SSH_IDENTITY/#\~/$HOME}" -o IdentitiesOnly=yes); fi
  ssh "${args[@]}" "$TARGET" "powershell -NoProfile -EncodedCommand $b64" 2>&1
}

remote_scp() { # remote_scp <local> <windows-remote-path>
  local args=(-o BatchMode=yes)
  if [ -n "${SSH_IDENTITY:-}" ]; then args+=(-i "${SSH_IDENTITY/#\~/$HOME}" -o IdentitiesOnly=yes); fi
  scp "${args[@]}" "$1" "$TARGET:$2" 2>&1
}

preflight() {
  step "1/4 预检 ${TARGET}（只读）"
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
  if (\$LASTEXITCODE -eq 0) { "CLI_AUTH=ok" } else { "CLI_AUTH=login_required" }
} else { "CLI_AUTH=missing" }
\$b = @('C:\facet\git\usr\bin\bash.exe','C:\Program Files\Git\usr\bin\bash.exe')
"BASH=" + ((\$b | Where-Object { Test-Path \$_ }) -join ',')
"ROOT_EXISTS=" + (Test-Path '$ROOT')
PS
)
  local cli_auth="" cli_ver="" bashp="" os="" usr="" cli_exists="" root_exists=""
  while IFS='=' read -r k v; do
    v="${v%$'\r'}"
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
    missing) bad "目标机没有 doubao CLI（${CLI_PATH}）；桌面版豆包登录不算 CLI 登录" ;;
    *) bad "CLI 状态未知：'$cli_auth'" ;;
  esac
  if [ -n "$bashp" ]; then ok "有 bash：$bashp"; else warn "无 bash —— 不影响，bootstrap 会生成纯 cmd 启动器（bash 只用来 export 变量）"; fi
}

stop_legacy() {
  step "2/4 停掉同机其它「facet work 节点」任务，并停掉本节点旧进程（改了启动器参数要让它真重启）"
  local body
  read -r -d '' body <<'PS' || true
# 任务名里带 facet 的不一定都是 work 节点：老 cdp 时代的 `fleet node up` 任务（如 xinru2 的 FacetWorkNode）
# 仍在给别的账本服务，停了就是误伤。只停"启动器/脚本里真跑 work up"的任务；其余只报 KEEP_TASK 不碰。
function Get-NodeKind([string]$path) {
  if (-not (Test-Path $path)) { return 'missing' }
  $c = Get-Content $path -Raw -ErrorAction SilentlyContinue
  if ($c -match 'work\s+up') { return 'work' }
  if ($c -match 'fleet-node|fleet\s+node\s+up') { return 'fleet' }
  $subs = [regex]::Matches($c, '[A-Za-z]:[\\/][^"''\s]+\.(cmd|bat|ps1|sh)')
  foreach ($m in $subs) {
    $p2 = $m.Value
    if ($p2 -eq $path) { continue }
    if (Test-Path $p2) {
      $c2 = Get-Content $p2 -Raw -ErrorAction SilentlyContinue
      if ($c2 -match 'work\s+up') { return 'work' }
      if ($c2 -match 'fleet-node|fleet\s+node\s+up') { return 'fleet' }
    }
  }
  return 'unknown'
}
function Get-TaskKind($t) {
  $txt = ($t.Actions | ForEach-Object { [string]$_.Execute + ' ' + [string]$_.Arguments }) -join ' '
  if ($txt -match 'work\s+up') { return 'work' }
  $ms = [regex]::Matches($txt, '[A-Za-z]:[\\/][^"''\s]+\.(cmd|bat|ps1|sh)')
  foreach ($m in $ms) {
    $k = Get-NodeKind $m.Value
    if ($k -ne 'missing' -and $k -ne 'unknown') { return $k }
  }
  return 'unknown'
}
Get-ScheduledTask | Where-Object { $_.TaskName -match 'facet' -and $_.TaskName -ne '__TASK__' } | ForEach-Object {
  $k = Get-TaskKind $_
  if ($k -eq 'work') {
    "STOP_TASK " + $_.TaskName
    Stop-ScheduledTask -TaskName $_.TaskName -ErrorAction SilentlyContinue
    Disable-ScheduledTask -TaskName $_.TaskName -ErrorAction SilentlyContinue | Out-Null
  } else {
    "KEEP_TASK " + $_.TaskName + " (" + $k + "，不是 work 节点，不碰)"
  }
}
# 本节点自己的老进程也要停：计划任务已经在 Running 时 Start-ScheduledTask 是空操作，
# 只覆盖启动器不改环境 = 新参数永远不生效（stdout 仍然 PASS，是最难发现的一类假绿）。
Stop-ScheduledTask -TaskName '__TASK__' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'facet\.js' -and $_.CommandLine -match 'work up' } | ForEach-Object {
  "STOP_NODE " + $_.ProcessId
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}
"LEGACY_DONE"
PS
  printf '%s' "${body//__TASK__/$TASK_NAME}" | remote_ps | noise | sed 's/^/    /'
}

register() {
  step "3/4 下发 bootstrap 并以 $NODE_ID 注册（计划任务 ${TASK_NAME}）"
  local body local_bytes remote_bytes
  local_bytes=$(wc -c < "$BOOTSTRAP" | tr -d ' ')
  # 用 scp 传 bootstrap 文件，不要把 base64 塞进 -EncodedCommand：
  # 17KB 的 .ps1 → UTF-16LE base64 后约 60KB，远端命令行超长，sshd 直接回
  # "exec request failed on channel 0"，而且之前没把上传失败当回事——远端留下的还是上一次的旧 bootstrap。
  remote_scp "$BOOTSTRAP" "C:/facet/bootstrap-facet-node.ps1" | noise | sed 's/^/    /'
  remote_bytes=$(cat <<'PS' | remote_ps | grep -E '^BOOTSTRAP_BYTES=' | cut -d= -f2
"BOOTSTRAP_BYTES=" + (Get-Item 'C:\facet\bootstrap-facet-node.ps1').Length
PS
)
  remote_bytes="${remote_bytes%$'\r'}"
  if [ "${remote_bytes:-0}" = "$local_bytes" ]; then ok "bootstrap 已传：${local_bytes} 字节"; else bad "bootstrap 上传对不上：本地 ${local_bytes} / 远端 ${remote_bytes:-读不到}"; fi

  read -r -d '' body <<'PS' || true
# 1) 找这台机器上真正装了 facet dist 的位置（三台布局各不相同：<root>/facet-app、C:/facet/facet-app、C:/facet/app）
$cands = @(
  '__ROOT__/facet-app/node_modules/@finddatatechnology/facet/dist/facet.js',
  'C:/facet/facet-app/node_modules/@finddatatechnology/facet/dist/facet.js',
  'C:/facet/app/node_modules/@finddatatechnology/facet/dist/facet.js'
)
$facetDist = $cands | Where-Object { Test-Path $_ } | Select-Object -First 1
"FACET_DIST=" + ($(if ($facetDist) { $facetDist } else { '(未找到)' }))
# 2) run-bootstrap.ps1 写成**字面量脚本**直接 & 调 .ps1，不经过 powershell.exe 的原生命令行：
#    走命令行时 PS 5.1 会把参数里的双引号剥掉，-Projects '{"facet":"..."}' 变成 {facet:...} → bootstrap 判 JSON 非法。
#    写成脚本文件里由 PowerShell 自己解析单引号字符串，引号原样保留。
$proj = '{"facet":"__PROJ__"}'
$line = "& 'C:\facet\bootstrap-facet-node.ps1' -Store '__STORE__' -NodeId '__NODE__' -Root '__ROOT__' -Projects '" + $proj + "' -Capabilities '__CAPS__' -AcpCommand '__CLI__' -IntervalMs 30000 -TaskName '__TASK__' -GitDelivery __GD__"
if ('__GREMOTE__') { $line += " -GitRemote '__GREMOTE__'" }
if ('__GBASE__') { $line += " -GitBaseRef '__GBASE__'" }
if ($facetDist) { $line += " -FacetDist '$facetDist'" }
New-Item -ItemType Directory -Force -Path '__ROOT__' | Out-Null
Set-Content -Path 'C:\temp\run-bootstrap.ps1' -Value $line -Encoding UTF8
$p = Start-Process powershell -ArgumentList ('-NoProfile -ExecutionPolicy Bypass -File C:\temp\run-bootstrap.ps1') -Wait -PassThru -NoNewWindow -RedirectStandardOutput 'C:\temp\bootstrap-out.txt' -RedirectStandardError 'C:\temp\bootstrap-err.txt'
"BOOTSTRAP_EXIT=" + $p.ExitCode
"BOOTSTRAP_TAIL=" + ((Get-Content 'C:\temp\bootstrap-out.txt' -Tail 8) -join ' | ')
$t = Get-ScheduledTask -TaskName '__TASK__' -ErrorAction SilentlyContinue
if ($t -and $t.State -eq 'Disabled') { Enable-ScheduledTask -TaskName '__TASK__' | Out-Null; "ENABLED_TASK=__TASK__" }
if ($t) { Start-ScheduledTask -TaskName '__TASK__' -ErrorAction SilentlyContinue; "STARTED_TASK=__TASK__" }
Get-ChildItem '__ROOT__' -Filter 'start-node.*' -ErrorAction SilentlyContinue | ForEach-Object {
  $hit = Select-String -Path $_.FullName -Pattern 'FACET_WORK_GIT_DELIVERY' -Quiet
  $val = ''
  if ($hit) { $m = Select-String -Path $_.FullName -Pattern 'FACET_WORK_GIT_DELIVERY[="]+\s*([01])' | Select-Object -First 1; if ($m) { $val = $m.Matches[0].Groups[1].Value } }
  "LAUNCHER=" + $_.Name + " GITDELIVERY=" + [bool]$hit + " GITDELIVERY_VAL=" + $val
}
Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'facet\.js' -and $_.CommandLine -match 'work up' } | ForEach-Object { "NODE_PROC=" + $_.ProcessId }
PS
  body=${body//__ROOT__/$ROOT}
  body=${body//__PROJ__/$PROJECT_ROOT}
  body=${body//__STORE__/$STORE}
  body=${body//__NODE__/$NODE_ID}
  body=${body//__CAPS__/$CAPABILITIES}
  body=${body//__CLI__/$CLI_PATH}
  body=${body//__TASK__/$TASK_NAME}
  body=${body//__GD__/$GIT_DELIVERY}
  body=${body//__GREMOTE__/$GIT_REMOTE}
  body=${body//__GBASE__/$GIT_BASE_REF}
  printf '%s' "$body" | remote_ps | noise | sed 's/^/    /' | tee /tmp/.onboard-register.raw | LC_ALL=C tr -d '\r' > /tmp/.onboard-register.out
  grep -q 'GITDELIVERY=True' /tmp/.onboard-register.out || bad "启动器里没有钉住 FACET_WORK_GIT_DELIVERY（机器/用户级同名变量会漏进节点进程）"
  grep -q "GITDELIVERY_VAL=${GIT_DELIVERY}$" /tmp/.onboard-register.out || bad "启动器里 FACET_WORK_GIT_DELIVERY 的值不是期望的 ${GIT_DELIVERY}"
  grep -q 'BOOTSTRAP_EXIT=0' /tmp/.onboard-register.out || bad "bootstrap 退出码不是 0：看 C:\\temp\\bootstrap-out.txt / bootstrap-err.txt"
  return 0
}

verify_ledger() {
  step "4/4 台账验收：$NODE_ID 必须 online、带 doubao-acp、心跳 ≤ ${HB_MAX_AGE}s"
  local i st s1 hb c1 age
  for i in $(seq 1 "$WAIT_TICKS"); do
    st=$(node "$FACET_CLI" work nodes --space "$SPACE" 2>/dev/null | node -e '
      let raw="";try{raw=require("fs").readFileSync(0,"utf8")}catch(e){}
      const m=raw.match(/\{"ok".*\}/); if(!m){console.log("noread");process.exit(0)}
      let j;try{j=JSON.parse(m[0])}catch(e){console.log("noparse");process.exit(0)}
      const id=process.argv[1]; const n=(j.nodes||[]).find(x=>x.nodeId===id);
      if(!n){console.log("absent");process.exit(0)}
      const caps=(n.capabilities||[]);
      console.log([n.status,n.heartbeatAt,caps.includes("doubao-acp")?"acp":"noacp"].join(" "));
    ' "$NODE_ID")
    s1=$(printf '%s' "$st" | awk '{print $1}')
    hb=$(printf '%s' "$st" | awk '{print $2}')
    c1=$(printf '%s' "$st" | awk '{print $3}')
    case "$s1" in
      absent) printf '    第 %ss：台账里还没有 %s\n' "$((i*5))" "$NODE_ID" ;;
      noread|noparse) printf '    第 %ss：台账读不出来\n' "$((i*5))" ;;
      *)
        age=$(( ($(date +%s) * 1000 - ${hb:-0}) / 1000 ))
        if [ "$s1" = "online" ] && [ "$c1" = "acp" ] && [ "$age" -le "$HB_MAX_AGE" ]; then
          ok "$NODE_ID online，心跳 ${age}s 前，能力含 doubao-acp —— 已可领 ACP 单"
          return 0
        fi
        printf '    第 %ss：status=%s 心跳=%ss 能力=%s\n' "$((i*5))" "$s1" "$age" "$c1"
        ;;
    esac
    sleep 5
  done
  bad "验收没过：$NODE_ID 在 ${WAIT_TICKS}x5s 内没有新鲜心跳；看远端 C:\\temp\\bootstrap-out.txt / bootstrap-err.txt"
  return 1
}

case "$MODE" in
  check)
    preflight
    step "台账现状（只读）"
    node "$FACET_CLI" work nodes --space "$SPACE" 2>&1 | sed 's/^/    /' | cut -c1-200 || bad "台账读不出来"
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
