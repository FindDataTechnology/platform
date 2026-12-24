#!/usr/bin/env python3
"""edge-caddy-boot-order 探针：边缘机 Caddy 是否 active 且真绑定成功。

判据（openspec/changes/edge-caddy-boot-order/proposal.md 判据 3）：
  · cheap1 上 `systemctl is-active caddy` == active；
  · Caddy admin 端点（Caddyfile 的 `admin localhost:20198`）出 200；
  · :9000 的 bind 地址（100.64.0.11）在 tailscale0 上存在——这是 12-14 事故
    的直接失败点，单看 is-active 判不出（服务 active、监听没起来）。

另有一个 `--lint-dropin`：**装机前**验 drop-in 本身能不能真等到地址。判据不能停在
「文件里有个 ExecStartPre 字样」——那份文件在 systemd 的解析链上是可以静默失效的
（见下面 CUNESCAPE 一节，12-21 实测 gitee/main 上那份就是这样）。

退出码：0 全绿 / 1 有一项红 / 2 判不出（ssh 不通、命令缺失——判不出 ≠ 通过）。

用法：
  edge_caddy_boot_probe.py                 # 打默认边缘机 cheap1
  edge_caddy_boot_probe.py --host cheap2   # 或任意 ssh 别名
  edge_caddy_boot_probe.py --lint-dropin   # 不给值时先试 edge/…，再试 fd-infra-deploy/edge/…（本仓 vendored 副本）
  edge_caddy_boot_probe.py --lint-dropin edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf
  edge_caddy_boot_probe.py --lint-git-ref   # 判「真源 ref:path 上那份」= --lint-git-ref gitee/main:<DROPIN_REL>
  edge_caddy_boot_probe.py --lint-git-ref origin/main:edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf
  edge_caddy_boot_probe.py --selftest      # 夹具自证（judge 五例 + ssh 判不出六例 + check 退出码 0/1/2 六例
                                           #   + drop-in 解析/取值六例 + 桩 ip 实跑三例 + 实跑判据四例
                                           #   + 超时放行两例 + ref:path 解析七例 + lint 入口两例
                                           #   + 默认路径解析四例 + lint-git-ref 端到端六例：真 git 仓里
                                           #   坏夹具 rc=1 / 好夹具 rc=0 / 缺 ref、缺文件、坏 spec、
                                           #   选项注入 rc=2）
"""
from __future__ import annotations

import argparse
import contextlib
import io
import os
import re
import subprocess
import sys
import tempfile

DEFAULT_HOST = "cheap1"
ADMIN_URL = "http://localhost:20198/config/"
BIND_IP = "100.64.0.11"
IFACE = "tailscale0"
# 尾斜杠锚定地址边界：只认 `inet 100.64.0.11/32`，不认 `100.64.0.110`（与 drop-in 的
# `grep -qF 100.64.0.11/` 同口径）。
BIND_MARK = f"inet {BIND_IP}/"


def run(host: str, cmd: str, timeout: int = 25) -> tuple[int, str]:
    try:
        p = subprocess.run(
            ["ssh", "-o", "ConnectTimeout=10", "-o", "BatchMode=yes", host, cmd],
            capture_output=True, text=True, timeout=timeout,
        )
        return p.returncode, (p.stdout or "") + (p.stderr or "")
    except subprocess.TimeoutExpired:
        return 124, "ssh timeout"
    except OSError as exc:
        return 127, f"ssh spawn failed: {exc}"


def judge(active: str, admin_rc: int, addr_out: str) -> list[str]:
    """Pure judge over the three raw readings; returns the list of red items."""
    problems = []
    if active.strip() != "active":
        problems.append(f"systemctl is-active caddy = {active.strip() or '<empty>'} (want active)")
    if admin_rc != 0:
        problems.append(f"admin endpoint {ADMIN_URL} not reachable (rc={admin_rc})")
    if BIND_MARK not in addr_out:
        problems.append(f"{IFACE} does not carry {BIND_IP} yet (bind target missing)")
    return problems


# ssh 传输失败 / 远端命令缺失 = 判不出（退出码 2），不是判红（1）——
# 判不出 ≠ 通过，但也不该把「ssh 挂了」谎报成「caddy 服务红」。
CANNOT_JUDGE_RCS = (124, 127, 255)
CANNOT_JUDGE_MARKERS = (
    "Permission denied",
    "Could not resolve",
    "Connection refused",
    "Connection timed out",
    "Operation timed out",
    "No route to host",
    "Host key verification failed",
    "ssh timeout",
    "ssh spawn failed",
)


def transport_failed(rc: int) -> bool:
    """Pure: ssh 传输 / 远端命令缺失的 rc 口径——判不出（2），不是判红（1）。"""
    return rc in CANNOT_JUDGE_RCS


def cannot_judge(rc: int, out: str) -> bool:
    """Pure: True when the ssh transport / remote command itself failed, so no verdict is possible."""
    if transport_failed(rc):
        return True
    return any(m in out for m in CANNOT_JUDGE_MARKERS)


def check(host: str, runner=None) -> int:
    """Probe host; exit code 0=ok / 1=red / 2=cannot judge.

    `runner(host, cmd) -> (rc, out)` defaults to the real ssh runner; the selftest
    injects a fake runner so the 0/1/2 exit mapping itself is fixture-proven.
    """
    runner = runner or run
    rc_a, out_a = runner(host, "systemctl is-active caddy")
    if cannot_judge(rc_a, out_a):
        first = out_a.strip().splitlines()[:1]
        print(f"probe: cannot judge — ssh to {host} unavailable: {first}")
        return 2
    active = out_a.strip().splitlines()[0] if out_a.strip() else ""
    rc_h, _ = runner(host, f"curl -fsS -o /dev/null -w '%{{http_code}}' -m 5 {ADMIN_URL}")
    rc_i, out_i = runner(host, f"ip -4 addr show {IFACE}")
    if transport_failed(rc_h) or transport_failed(rc_i):
        # ssh 在三次读取之间掉线（rc=255/124/127）不能谎报成服务红——判不出。
        # 注意 curl 的 rc=7 / "Connection refused" 是 admin 端点真不通，走 judge 判红。
        print(f"probe: cannot judge — ssh to {host} dropped mid-probe (rc={rc_h}/{rc_i})")
        return 2
    problems = judge(active, rc_h, out_i)
    if problems:
        for p in problems:
            print(f"probe: RED — {p}")
        return 1
    print(f"probe: ok — caddy active on {host}, admin 200, {IFACE} carries {BIND_IP}")
    return 0


# ---------------------------------------------------------------- drop-in lint
# systemd 解析 ExecStartPre 的完整口径（exec_spawn → extract_first_word）：
#   ① 先对值做 C 反转义（`\"` → `"`，`\\` → `\`）；
#   ② 再按它自己的引号规则切 argv（单/双引号成组，引号本身去掉）；
#   ③ 最后 execve(argv)——**不会把切出来的字符串再交给 shell 解析**。
# 所以「/bin/sh -c '<脚本>'」这种把脚本套进引号的写法，脚本里若还有 `\"` 就死在第 ①
# 步：反转义把内层引号吃成裸 `"`，第 ② 步切出来的 inner 脚本破损，`sh -c` 报
# `syntax error: unexpected end of file` → 等待循环一次都不跑，drop-in 退化成
# 一个只打印告警的空壳（2026-12-21 实测 gitee/main 上那份就是这样，见
# FIXTURE_PRE_SHIPPED_BROKEN）。「文件里有 ExecStartPre 字样」这个判据对此是瞎的。
CUNESCAPE = {
    "a": "\a", "b": "\b", "f": "\f", "n": "\n", "r": "\r",
    "t": "\t", "v": "\v", "\\": "\\", '"': '"', "'": "'", "s": " ",
}

DROPIN_REL = "edge/systemd/caddy.service.d/10-tailscale-bind-readiness.conf"
READY_WAIT_MAX = 120  # 就绪等待上限；与 drop-in 里 timeout 的值同口径
# 本 change 的白名单路径是 `fd-infra-deploy/<DROPIN_REL>`——Tide 在 paas 仓里提交的
# vendored 副本；只有在 fd-infra-deploy 仓根跑时才是裸 `<DROPIN_REL>`。默认值两种布局
# 都认，免得在 paas 工作树根上跑出 `cannot judge`，还以为是判据坏了。
VENDORED_PREFIX = "fd-infra-deploy"


def resolve_dropin_arg(value: str, cwd: str, exists) -> str:
    """纯函数：`--lint-dropin` 的取值 → 实际要读的相对路径。

    显式给了路径就照用（不替调用者猜）。拿到默认值（=DROPIN_REL）时，先试仓根布局
    `<DROPIN_REL>`，再试 vendored 布局 `<VENDORED_PREFIX>/<DROPIN_REL>`。两处都没有
    就把 DROPIN_REL 原样返回，让 lint_dropin 报 `cannot judge` 并带一个看得懂的路径——
    判据宁可说「读不到」，也不静默去读别处的同名文件。
    """
    if value != DROPIN_REL:
        return value
    for cand in (DROPIN_REL, os.path.join(VENDORED_PREFIX, DROPIN_REL)):
        if exists(os.path.join(cwd, cand)):
            return cand
    return DROPIN_REL

# 两段真实数据（verbatim，别改写成「更漂亮的写法」——负例的价值就在它是真的）：
# ① 0481cca5（gitee/main 现役）那份的 ExecStartPre：内层 \" 会被 C 反转义吃掉。
FIXTURE_PRE_SHIPPED_BROKEN = r"""/bin/sh -c 'timeout 120 sh -c "until ip -4 addr show tailscale0 2>/dev/null | grep -q \"inet 100.64.0.11\"; do sleep 1; done" || echo "caddy-boot-order: tailscale0 未在 120s 内就绪，继续启动（探针会报红）" >&2'"""
# ② 加固后的同一行：内层不加引号（模式串只当无引号词），尾斜杠锚地址边界，尾上 exit 0。
FIXTURE_PRE_GOOD = r"""/bin/sh -c 'timeout 120 sh -c "until ip -4 addr show tailscale0 2>/dev/null | grep -qF 100.64.0.11/; do sleep 1; done" || echo "caddy-boot-order: tailscale0 120s 内未带 100.64.0.11，按约定放行启动（探针会报红）" >&2; exit 0'"""
# ③ 去掉超时兜底的形态：撞上限时退出码非 0，把 Caddy 按死在 activating——
#    「超时也放行」这条只有实跑证得出（静态查 `exit 0` 字样证不了它真返回 0）。
FIXTURE_PRE_NO_FALLBACK = r"""/bin/sh -c 'timeout 120 sh -c "until ip -4 addr show tailscale0 2>/dev/null | grep -qF 100.64.0.11/; do sleep 1; done"'"""


def cunescape(s: str) -> str:
    """systemd cunescape_all()：解掉反斜杠转义；认不出的转义原样保留（两个字符）。"""
    out, i = [], 0
    while i < len(s):
        if s[i] == "\\" and i + 1 < len(s):
            nxt = s[i + 1]
            if nxt in CUNESCAPE:
                out.append(CUNESCAPE[nxt])
                i += 2
                continue
            out.append(s[i:i + 2])
            i += 2
            continue
        out.append(s[i])
        i += 1
    return "".join(out)


def argv_split(s: str) -> list:
    """systemd extract_first_word(EXTRACT_UNQUOTE)：引号只成组、去掉自身，不二次解析。

    注意：引号里不带反斜杠转义（EXTRACT_UNQUOTE 无语义）——这正是 inner 脚本
    被切碎之后 sh 才报语法错的原因，不能在这里「顺手修好」，否则判据失真。
    """
    argv, cur, in_s, in_d, have, i = [], [], False, False, False, 0
    while i < len(s):
        c = s[i]
        if c == " " and not in_s and not in_d:
            if have:
                argv.append("".join(cur))
                cur, have = [], False
            i += 1
            continue
        if c == "'" and not in_d:
            in_s = not in_s
            have = True
        elif c == '"' and not in_s:
            in_d = not in_d
            have = True
        elif c == "\\" and i + 1 < len(s) and not in_s and not in_d:
            cur.append(s[i + 1])
            have = True
            i += 2
            continue
        else:
            cur.append(c)
            have = True
        i += 1
    if have:
        argv.append("".join(cur))
    return argv


def parse_dropin(text: str) -> dict:
    """drop-in 文本 → {section: {key: value}}；注释、非 `k=v` 行忽略；同名后者胜。"""
    out, section = {}, None
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line[0] in "#;":
            continue
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1]
            out.setdefault(section, {})
            continue
        if section is None or "=" not in line:
            continue
        key, _, value = line.partition("=")
        out[section][key.strip()] = value.strip()
    return out


def sh_syntax(script: str) -> tuple:
    """只判语法：脚本落临时文件跑 `sh -n`（不执行）。返回 (rc, err)。"""
    d = tempfile.mkdtemp(prefix="dropin-syntax-")
    try:
        path = os.path.join(d, "pre.sh")
        with open(path, "w", encoding="utf-8") as f:
            f.write(script + "\n")
        p = subprocess.run(["/bin/sh", "-n", path], capture_output=True, text=True, timeout=10)
        return p.returncode, (p.stderr or "") + (p.stdout or "")
    except subprocess.TimeoutExpired:
        return 124, "sh -n timeout"
    except OSError as exc:
        return 127, f"sh spawn failed: {exc}"
    finally:
        subprocess.run(["/bin/rm", "-rf", d], capture_output=True)


def lint_dropin_text(text: str) -> tuple:
    """纯函数：drop-in 文本 → (problems, argv, script)。problems 空 = 这份 drop-in 真会等。"""
    problems = []
    conf = parse_dropin(text)
    unit = conf.get("Unit", {})
    service = conf.get("Service", {})
    argv, script, bound = [], "", None

    pre = service.get("ExecStartPre")
    if not pre:
        problems.append("缺 ExecStartPre：启动不等 tailscale0 就绪，12-14 的 bind race 原样回来")
    else:
        argv = argv_split(cunescape(pre))
        if len(argv) != 3 or argv[0] != "/bin/sh" or argv[1] != "-c":
            problems.append(
                "ExecStartPre 经 C 反转义+切词后不是 3 个词（/bin/sh -c <脚本>），实得 %d 个：%r"
                "——内层引号被反转义吃坏，脚本会 syntax error，等待循环一次都不跑"
                % (len(argv), argv[:4])
            )
            argv = []
        else:
            script = argv[2]

    if script:
        rc, err = sh_syntax(script)
        if rc != 0:
            problems.append("就绪脚本 sh -n 语法不过：%s" % err.strip()[:140])
        if BIND_IP + "/" not in script:
            problems.append(
                "就绪脚本里没有 %s/（尾斜杠锚地址边界），会把 100.64.0.110 误配成 %s 而放行"
                % (BIND_IP, BIND_IP)
            )
        m = re.search(r"\btimeout\s+(\d+)\s", script)
        if not m:
            problems.append("就绪脚本没有 timeout 上限：tailscaled 永远不就绪时 Caddy 被按死在 activating")
        else:
            bound = int(m.group(1))
            if bound > READY_WAIT_MAX:
                problems.append(
                    "就绪等待上限 %ds 超过 %ds：超时那条路永远走不到，等于把启动无限拖长"
                    % (bound, READY_WAIT_MAX)
                )
        if "exit 0" not in script:
            problems.append("超时后没有 exit 0 放行路径：等不到地址会让启动直接失败（比起在旧地址更糟）")

    if unit.get("StartLimitIntervalSec") != "0":
        problems.append("Unit 缺 StartLimitIntervalSec=0：默认重试几次就 failed 不再尝试（正是 18 分钟的放大器）")
    for dep in ("After", "Wants"):
        if "tailscaled.service" not in unit.get(dep, ""):
            problems.append("Unit 的 %s= 没钉 tailscaled.service：手写单元重写/换包时启动顺序依赖会丢" % dep)

    if service.get("Restart") != "always":
        problems.append("Service 的 Restart 不是 always（实得 %r）：启动失败不自动重试" % service.get("Restart"))
    if not service.get("RestartSec"):
        problems.append("Service 缺 RestartSec：重试间隔走默认，且无显式意图")
    tss = service.get("TimeoutStartSec")
    if not tss:
        problems.append(
            "Service 缺 TimeoutStartSec：手写单元实测吃默认 TimeoutStartUSec=90s，会在 %ds 的就绪等待中途腰斩"
            % (bound or READY_WAIT_MAX)
        )
    elif not tss.isdigit():
        problems.append("Service 的 TimeoutStartSec=%r 不是纯秒数（判不出是否盖得住就绪等待）" % tss)
    elif bound and int(tss) < bound + 30:
        problems.append(
            "TimeoutStartSec=%ss 小于就绪上限 %ds+30s：ExecStartPre 会在 systemd 的启动超时前被杀"
            % (tss, bound)
        )
    return problems, argv, script


def replay_wait(script: str, ready_after: int, limit: int = 25) -> tuple:
    """用桩 `ip` 实跑就绪脚本：第 ready_after 次调用起接口才带上地址。

    返回 (rc, ip_calls, err, timed_out)。`sh -n` 只证语法过；「地址没到时真会重试、
    到了真会放行」只能靠实跑，这是 drop-in 唯一的硬证据。

    同时桩掉 `timeout`：宿主上有没有 coreutils 不该改变判定（上限本身由静态判据管），
    而真 coreutils 在这台 mac 上实测不生效。
    """
    d = tempfile.mkdtemp(prefix="dropin-replay-")
    calls = os.path.join(d, "calls")
    stub = os.path.join(d, "ip")
    with open(stub, "w", encoding="utf-8") as f:
        f.write(
            "#!/bin/sh\n"
            "n=0\n"
            'if [ -f "%s" ]; then n=$(wc -l < "%s"); fi\n'
            'echo call >> "%s"\n'
            'if [ "$n" -ge %d ]; then\n'
            "  printf '2: tailscale0: <POINTOPOINT,MULTICAST,NOARP,UP,LOWER_UP> mtu 1280\\n'\n"
            "  printf '    inet 100.64.0.11/32 scope global tailscale0\\n'\n"
            "else\n"
            "  printf '2: tailscale0: <POINTOPOINT,MULTICAST,NOARP> mtu 1280\\n'\n"
            "fi\n" % (calls, calls, calls, ready_after)
        )
    stub_to = os.path.join(d, "timeout")
    with open(stub_to, "w", encoding="utf-8") as f:
        f.write('#!/bin/sh\nshift\nexec "$@"\n')
    os.chmod(stub, 0o755)
    os.chmod(stub_to, 0o755)
    env = dict(os.environ, PATH=d + ":/bin:/usr/bin:/usr/sbin:/opt/homebrew/bin")
    timed_out = False
    try:
        p = subprocess.run(["/bin/sh", "-c", script], capture_output=True, text=True,
                           timeout=limit, env=env)
        rc, err = p.returncode, p.stderr
    except subprocess.TimeoutExpired:
        rc, err, timed_out = 124, "replay timeout", True
    finally:
        calls_n = 0
        if os.path.exists(calls):
            with open(calls, encoding="utf-8") as f:
                calls_n = sum(1 for _ in f)
        subprocess.run(["/bin/rm", "-rf", d], capture_output=True)
    return rc, calls_n, err.strip()[:140], timed_out


def judge_replay(rc: int, calls: int, timed_out: bool, want_calls: int = 3) -> list:
    """纯判据：一次桩 `ip` 实跑的结果 → 红项列表。

    `calls` 才是「等没等」的唯一读数：内层脚本被 systemd 的解析链切碎时，`sh -n`
    照样绿（外层语法成立），真跑起来却是 `sh -c` 立刻 syntax error、`||` 分支接管、
    rc=0 且 **ip 一次都没被调用**——看起来成功，其实什么都没防。
    """
    problems = []
    if timed_out:
        problems.append("实跑没在上限内结束：就绪脚本会挂死启动")
    elif rc != 0:
        problems.append("实跑退出码 %s（应为 0）：等不到地址会把启动判成失败" % rc)
    if calls < want_calls:
        problems.append(
            "等待循环没跑起来：只调用 ip %d 次（要 ≥%d）——内层脚本在 ExecStartPre 的解析链上被切碎"
            % (calls, want_calls)
        )
    return problems


def replay_timeout_path(script: str, limit: int = 10) -> tuple:
    """撞上限那条路：桩 `timeout` 立刻返回 124（等价 coreutils 到点被杀）。

    「等不到地址也放行启动」是 spec 明写的取舍（宁可起在旧地址被探针报红，不要永久
    activating）。它只落在 `|| …` 那一跳上——静态查 `exit 0` 字样证不了它真会返回 0，
    所以这里实跑一次。返回 (rc, err)。
    """
    d = tempfile.mkdtemp(prefix="dropin-timeout-")
    stub_to = os.path.join(d, "timeout")
    with open(stub_to, "w", encoding="utf-8") as f:
        f.write("#!/bin/sh\nexit 124\n")
    os.chmod(stub_to, 0o755)
    env = dict(os.environ, PATH=d + ":/bin:/usr/bin:/usr/sbin:/opt/homebrew/bin")
    try:
        p = subprocess.run(["/bin/sh", "-c", script], capture_output=True, text=True,
                           timeout=limit, env=env)
        rc, err = p.returncode, p.stderr
    except subprocess.TimeoutExpired:
        rc, err = 124, "replay timeout"
    finally:
        subprocess.run(["/bin/rm", "-rf", d], capture_output=True)
    return rc, (err or "").strip()[:140]


def judge_timeout_path(rc: int, err: str = "") -> list:
    """纯判据：撞上限后的退出码 → 红项列表。非 0 就是把 Caddy 按在 activating。"""
    if rc == 0:
        return []
    return ["撞上就绪上限后没有放行（rc=%s，应为 0）：等不到地址会把启动判成失败，"
            "永久停在 activating 比起在旧地址更糟；stderr=%r" % (rc, err)]


def lint_text(text: str, label: str, prefix: str = "lint-dropin") -> int:
    """纯判据入口：drop-in 文本 → 0=装上真会等 / 1=装上等于没装 / 2=判不出（文本读不到）。

    `lint_dropin`（本地文件）与 `lint_from_git`（真源 ref 上的那份）都走这里，
    免得「判本地是绿的、判真源是另一套逻辑」。
    """
    problems, argv, script = lint_dropin_text(text)
    replay_problems, calls, err = [], 0, ""
    timeout_problems = []
    if script:
        # 静态判据抓不到「内层脚本被切碎」这类伤：sh -n 看的是外层，语法成立。
        # 只有真跑一次、数 ip 被调用几次才判得出来，所以这里无条件实跑（有上限）。
        rc, calls, err, to = replay_wait(script, 2, limit=15)
        replay_problems = judge_replay(rc, calls, to)
        # 另一条只有实跑才证的：撞上就绪上限时**必须放行启动**，不能把 Caddy 按死在
        # activating。桩 `timeout` 立刻返回 124，等价上限到点。
        to_rc, to_err = replay_timeout_path(script)
        timeout_problems = judge_timeout_path(to_rc, to_err)
    all_problems = problems + replay_problems + timeout_problems
    if all_problems:
        for p in all_problems:
            print("%s: RED — %s" % (prefix, p))
        if replay_problems and not any("sh -n" in p for p in problems):
            print("%s: 说明 — 这段脚本 sh -n 是绿的（外层语法成立），"
                  "坏在内层 `sh -c`，只能靠实跑抓；实跑 stderr: %r" % (prefix, err))
        return 1
    print("%s: ok — 解析成 3 个词、%d 次 ip 调用后就绪放行、超时上限到点仍放行（%s）"
          % (prefix, calls, label))
    return 0


def lint_dropin(path: str) -> int:
    """装机前闸：这份 drop-in 装上后真会等到 100.64.0.11 吗？0=会 / 1=不会 / 2=判不出。"""
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError as exc:
        print("lint-dropin: cannot judge — %s" % exc)
        return 2
    return lint_text(text, path, prefix="lint-dropin")


# --------------------------------------------------- 判真源：<ref>:<path> 上那份
# 「文件里有 ExecStartPre 字样」这种判据对 0481cca5 是瞎的：那份文件在，字也在，
# 装上却不生效。要判真源，就得把 ref 上那份的**内容**取出来，走同一条 lint_text，
# 而不是 grep。
DEFAULT_GIT_REPO = os.path.expanduser("~/finddata/fd-infra-deploy")
DEFAULT_GIT_REF = "gitee/main"


def split_ref_path(spec: str) -> tuple:
    """纯函数：`<ref>:<path>` → (ref, path)。ref 里可以有 `/`（gitee/main、origin/main），
    分隔符是第一个冒号（git 的 ref 名不含冒号）。不合形态或 path 以 `-` 开头（会被
    `git show` 当选项）一律 ValueError——判据不能在解析这步静默糊过去。
    """
    if ":" not in spec:
        raise ValueError("%r 不是 <ref>:<path> 形态（缺冒号）" % spec)
    ref, path = spec.split(":", 1)
    if not ref:
        raise ValueError("%r 的 ref 为空" % spec)
    if not path:
        raise ValueError("%r 的 path 为空" % spec)
    if path.startswith("-"):
        raise ValueError("%r 的 path 以 - 开头：git show 会把它当选项，不判" % spec)
    return ref, path


def git_show(repo: str, ref: str, path: str) -> tuple:
    """`git -C <repo> show <ref>:<path>` → (rc, stdout|stderr)。"""
    try:
        p = subprocess.run(["git", "-C", repo, "show", "%s:%s" % (ref, path)],
                           capture_output=True, text=True, timeout=15)
        return p.returncode, (p.stdout if p.returncode == 0 else p.stderr)
    except subprocess.TimeoutExpired:
        return 124, "git show timeout"
    except OSError as exc:
        return 127, "git spawn failed: %s" % exc


def lint_from_git(repo: str, spec: str) -> int:
    """判真源：`<repo>` 的 `<ref>:<path>` 那份装上后真会等吗？0=会 / 1=不会 / 2=判不出。"""
    try:
        ref, path = split_ref_path(spec)
    except ValueError as exc:
        print("lint-git-ref: cannot judge — %s" % exc)
        return 2
    rc, text = git_show(repo, ref, path)
    if rc != 0:
        print("lint-git-ref: cannot judge — git show %s:%s 在 %s 上失败（rc=%s）：%r"
              % (ref, path, repo, rc, text.strip()[:140]))
        return 2
    return lint_text(text, "%s:%s @ %s" % (ref, path, repo), prefix="lint-git-ref")


def dropin_fixture(pre: str, omit=()) -> str:
    """自测夹具：把一段 ExecStartPre 填进一份完整 drop-in（其余字段取已知绿值）。"""
    common = {"StartLimitIntervalSec": "0", "After": "tailscaled.service",
              "Wants": "tailscaled.service", "Restart": "always",
              "RestartSec": "5", "TimeoutStartSec": "150"}
    unit_keys = ("StartLimitIntervalSec", "After", "Wants")
    svc_keys = ("Restart", "RestartSec", "TimeoutStartSec")
    unit = [k + "=" + common[k] for k in unit_keys if k not in omit]
    svc = ["ExecStartPre=" + pre] + [k + "=" + common[k] for k in svc_keys if k not in omit]
    return "[Unit]\n" + "\n".join(unit) + "\n\n[Service]\n" + "\n".join(svc) + "\n"


def selftest_lint_from_git() -> tuple:
    """端到端自证 `lint_from_git`：真 git 仓 + 坏/好两份真实夹具分挂两个 ref。

    只测 `split_ref_path`（解析）与 `lint_text`（判定）会漏掉中间那跳 `git show`：
    「真源 ref 上那份装上会不会等」这条判据自己若取错文件 / 取不到却判绿，selftest
    照样全绿。这里真建仓、真提交、真按 `ref:path` 取内容走同一个 `lint_from_git`。
    返回 (总数, 失败数)；git 起不来时整组记失败，不静默跳过。
    """
    cases = [
        ("main:" + DROPIN_REL, 0),          # 加固版：装上真会等
        ("broken:" + DROPIN_REL, 1),        # 0481cca5 现役那份：装上等于没装
        ("no-such-ref:" + DROPIN_REL, 2),   # ref 不存在 → 判不出，不是绿
        ("main:edge/systemd/caddy.service.d/no-such.conf", 2),  # 路径不存在 → 判不出
        ("main", 2),                        # 不是 ref:path 形态 → 判不出
        ("main:-p", 2),                     # path 以 - 开头（git 选项注入）→ 判不出
    ]
    d = tempfile.mkdtemp(prefix="lint-git-ref-")
    bad = 0
    try:
        def git(*args):
            p = subprocess.run(
                ["git", "-C", d, "-c", "user.name=selftest",
                 "-c", "user.email=selftest@local", "-c", "commit.gpgsign=false"]
                + list(args),
                capture_output=True, text=True, timeout=20,
            )
            return p.returncode

        ok = git("init", "-q") == 0 and git("symbolic-ref", "HEAD", "refs/heads/main") == 0
        path = os.path.join(d, DROPIN_REL)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as f:
            f.write(dropin_fixture(FIXTURE_PRE_SHIPPED_BROKEN))
        ok = ok and git("add", DROPIN_REL) == 0 and git("commit", "-q", "-m", "0481cca5 shape") == 0
        ok = ok and git("branch", "broken") == 0
        with open(path, "w", encoding="utf-8") as f:
            f.write(dropin_fixture(FIXTURE_PRE_GOOD))
        ok = ok and git("add", DROPIN_REL) == 0 and git("commit", "-q", "-m", "hardened") == 0
        if not ok:
            print("selftest FAIL: lint_from_git fixture repo not built (git init/commit rc != 0)")
            return len(cases), len(cases)
        for spec, want in cases:
            with contextlib.redirect_stdout(io.StringIO()):
                got = lint_from_git(d, spec)
            if got != want:
                bad += 1
                print("selftest FAIL: lint_from_git(%r) -> rc=%s != %s" % (spec, got, want))
    finally:
        subprocess.run(["/bin/rm", "-rf", d], capture_output=True)
    return len(cases), bad


def selftest() -> int:
    cases = [
        ("active", 0, f"    inet {BIND_IP}/32 scope global {IFACE}", []),
        ("activating", 0, f"    inet {BIND_IP}/32 scope global {IFACE}",
         ["systemctl is-active caddy = activating (want active)"]),
        ("active", 7, f"    inet {BIND_IP}/32 scope global {IFACE}",
         [f"admin endpoint {ADMIN_URL} not reachable (rc=7)"]),
        ("active", 0, "    inet 10.0.0.5/24 scope global eth0",
         [f"{IFACE} does not carry {BIND_IP} yet (bind target missing)"]),
        # 地址边界负例：100.64.0.110 不是 100.64.0.11，不能因为前缀子串匹配而放行。
        ("active", 0, f"    inet {BIND_IP}0/32 scope global {IFACE}",
         [f"{IFACE} does not carry {BIND_IP} yet (bind target missing)"]),
    ]
    bad = 0
    for active, rc, addr, want in cases:
        got = judge(active, rc, addr)
        if got != want:
            bad += 1
            print(f"selftest FAIL: active={active!r} rc={rc} -> {got!r} != {want!r}")
    transport = [
        (255, "ssh: connect to host cheap1 port 22: Connection refused", True),
        (124, "ssh timeout", True),
        (127, "ssh spawn failed: [Errno 2] No such file or directory: 'ssh'", True),
        # rc 不在 CANNOT_JUDGE_RCS 里、但输出带传输失败标记（如 ssh 包装脚本把
        # 认证失败归一成 rc=1）：marker 分支必须自己判不出，不能被 judge 当服务红。
        (1, "Permission denied (publickey).", True),
        (0, "active\n", False),
        (3, "inactive\n", False),
    ]
    tbad = 0
    for rc, out, want in transport:
        got = cannot_judge(rc, out)
        if got != want:
            tbad += 1
            print(f"selftest FAIL: cannot_judge(rc={rc}, out={out!r}) -> {got!r} != {want!r}")
    # check() 的 0/1/2 三态退出码自证：注入假 runner，不碰真 ssh。
    # 每行 = (rc_a, out_a, rc_h, out_h, rc_i, out_i, want_exit)
    exit_cases = [
        (0, "active\n", 0, "", 0, f"    inet {BIND_IP}/32 scope global {IFACE}", 0),
        (3, "inactive\n", 0, "", 0, f"    inet {BIND_IP}/32 scope global {IFACE}", 1),
        # curl rc=7（admin 端点真不通）是判红，不是判不出（2）。
        (0, "active\n", 7, "curl: (7) Failed to connect", 0,
         f"    inet {BIND_IP}/32 scope global {IFACE}", 1),
        # ssh 一开始就不通：判不出（2）。
        (255, "ssh: connect to host cheap1 port 22: Connection refused", 255, "", 255, "", 2),
        # ssh 探到一半掉线（第一次成功、之后 rc=255）：判不出（2），不能谎报服务红。
        (0, "active\n", 255, "ssh: connection reset", 0,
         f"    inet {BIND_IP}/32 scope global {IFACE}", 2),
        # rc=1 但首读输出是 ssh 传输标记：走 marker 分支判不出（2），不误判成 caddy 红。
        (1, "Permission denied (publickey).", 0, "", 0,
         f"    inet {BIND_IP}/32 scope global {IFACE}", 2),
    ]
    ebad = 0
    for rc_a, out_a, rc_h, out_h, rc_i, out_i, want in exit_cases:
        def fake(host, cmd, _a=(rc_a, out_a), _h=(rc_h, out_h), _i=(rc_i, out_i)):
            if "is-active" in cmd:
                return _a
            if "curl" in cmd:
                return _h
            return _i
        with contextlib.redirect_stdout(io.StringIO()):
            got = check("cheap1", runner=fake)
        if got != want:
            ebad += 1
            print(f"selftest FAIL: check() exit={got} != {want} (a={rc_a}/{out_a!r} h={rc_h} i={rc_i})")
    # drop-in lint 夹具：判据必须能被真实数据触发——负例①就是 0481cca5 现役那份原文。
    _fixture = dropin_fixture

    lint_cases = [
        # (夹具文本, 期望 problems 里命中的子串；空列表 = 必须判绿)
        (_fixture(FIXTURE_PRE_SHIPPED_BROKEN), ["尾斜杠", "exit 0"]),
        (_fixture(FIXTURE_PRE_GOOD), []),
        (_fixture(FIXTURE_PRE_GOOD, omit=("TimeoutStartSec",)), ["TimeoutStartSec"]),
        (_fixture(FIXTURE_PRE_GOOD.replace("100.64.0.11/", "100.64.0.11")), ["尾斜杠"]),
        (_fixture(FIXTURE_PRE_GOOD, omit=("After",)), ["After"]),
        (_fixture(FIXTURE_PRE_GOOD, omit=("StartLimitIntervalSec",)), ["StartLimitIntervalSec"]),
    ]
    lbad = 0
    for text, want in lint_cases:
        problems, _argv, _script = lint_dropin_text(text)
        if want:
            hit = all(any(sub in p for p in problems) for sub in want)
            ok = hit and problems
        else:
            ok = not problems
        if not ok:
            lbad += 1
            print("selftest FAIL: drop-in lint -> %r (want subset %r)" % (problems, want))
    # 桩 ip 实跑：证明「没就绪时真会重试、就绪时真会放行」；现役那份必须实测 0 次调用。
    replay_cases = [
        # (ExecStartPre, ready_after, 最少调用次数, 最多调用次数或 None)
        (FIXTURE_PRE_SHIPPED_BROKEN, 1, 0, 0),
        (FIXTURE_PRE_GOOD, 0, 1, None),
        (FIXTURE_PRE_GOOD, 2, 3, None),
    ]
    rbad = 0
    for pre, ready_after, want_min, want_max in replay_cases:
        argv = argv_split(cunescape(pre))
        if len(argv) != 3:
            rbad += 1
            print("selftest FAIL: replay fixture did not split into 3 tokens: %r" % (argv[:4],))
            continue
        rc, calls, err, to = replay_wait(argv[2], ready_after)
        bad_shape = to or rc != 0 or calls < want_min or (want_max is not None and calls > want_max)
        if want_max == 0 and calls != 0:
            bad_shape = True
        if bad_shape:
            rbad += 1
            print("selftest FAIL: replay ready_after=%d -> rc=%s calls=%s (want %s..%s) timed_out=%s err=%r"
                  % (ready_after, rc, calls, want_min, want_max, to, err))
    # judge_replay 本身的三态夹具（0 次调用 = 看起来成功其实没防）。
    judge_cases = [
        ((0, 0, False, 3), False),
        ((0, 4, False, 3), True),
        ((0, 3, True, 3), False),
        ((1, 3, False, 3), False),
    ]
    jbad = 0
    for (rc, calls, to, want_calls), clean in judge_cases:
        got = judge_replay(rc, calls, to, want_calls)
        if (not got) != clean:
            jbad += 1
            print("selftest FAIL: judge_replay(rc=%s calls=%s timed_out=%s) -> %r" % (rc, calls, to, got))

    # ref:path 解析：要判「真源上那份」，解析这步就不能静默糊过去（含 git 选项注入）。
    ref_cases = [
        ("gitee/main:" + DROPIN_REL, True, ("gitee/main", DROPIN_REL)),
        ("origin/main:edge/a.conf", True, ("origin/main", "edge/a.conf")),
        ("HEAD~1:path.conf", True, ("HEAD~1", "path.conf")),
        (DROPIN_REL, False, None),
        (":edge/a.conf", False, None),
        ("gitee/main:", False, None),
        ("gitee/main:-p", False, None),
    ]
    rfbad = 0
    for spec, ok, want_pair in ref_cases:
        try:
            got = split_ref_path(spec)
        except ValueError:
            got = None
        if ok:
            if got != want_pair:
                rfbad += 1
                print("selftest FAIL: split_ref_path(%r) -> %r != %r" % (spec, got, want_pair))
        elif got is not None:
            rfbad += 1
            print("selftest FAIL: split_ref_path(%r) 该报错却给出 %r" % (spec, got))

    # lint 入口（静态 + 桩 ip 实跑合起来）的区分力自证：坏夹具必须判 1、好夹具必须判 0。
    # 这一条是「判据真的会红」的证——`sh -n` 对坏夹具本来就是绿的。
    lint_rc_cases = [
        (_fixture(FIXTURE_PRE_SHIPPED_BROKEN), 1),
        (_fixture(FIXTURE_PRE_GOOD), 0),
    ]
    lrbad = 0
    for text, want in lint_rc_cases:
        with contextlib.redirect_stdout(io.StringIO()):
            got = lint_text(text, "<fixture>")
        if got != want:
            lrbad += 1
            print("selftest FAIL: lint_text want rc=%s got %s" % (want, got))

    # 撞上限放行：只有实跑能证 `|| …; exit 0` 真的返回 0；去掉兜底那份必须变得不放行。
    timeout_cases = [
        (FIXTURE_PRE_GOOD, 0),
        (FIXTURE_PRE_NO_FALLBACK, 124),
    ]
    tc_bad = 0
    for pre, want in timeout_cases:
        argv = argv_split(cunescape(pre))
        if len(argv) != 3:
            tc_bad += 1
            print("selftest FAIL: timeout fixture did not split into 3 tokens: %r" % (argv[:4],))
            continue
        got, terr = replay_timeout_path(argv[2])
        if got != want:
            tc_bad += 1
            print("selftest FAIL: replay_timeout_path want rc=%s got %s (err=%r)" % (want, got, terr))
    if judge_timeout_path(0) != [] or not judge_timeout_path(124):
        tc_bad += 1
        print("selftest FAIL: judge_timeout_path 三态不对：%r / %r"
              % (judge_timeout_path(0), judge_timeout_path(124)))

    # 默认路径解析：本 change 的白名单是 vendored 布局（paas 仓里的 fd-infra-deploy/…），
    # 不能让不带值的 --lint-dropin 在那个根上空转成 rc=2。
    path_cases = [
        # (value, cwd, 存在的相对路径集合, 期望)
        (DROPIN_REL, "/repo", {DROPIN_REL}, DROPIN_REL),
        (DROPIN_REL, "/wt", {os.path.join(VENDORED_PREFIX, DROPIN_REL)},
         os.path.join(VENDORED_PREFIX, DROPIN_REL)),
        (DROPIN_REL, "/empty", set(), DROPIN_REL),
        ("mine.conf", "/empty", set(), "mine.conf"),
    ]
    pbad = 0
    for value, cwd, have, want in path_cases:
        def _exists(p, _cwd=cwd, _have=have):
            return os.path.relpath(p, _cwd) in _have
        got = resolve_dropin_arg(value, cwd, _exists)
        if got != want:
            pbad += 1
            print("selftest FAIL: resolve_dropin_arg(%r, %r) -> %r != %r"
                  % (value, cwd, got, want))

    # lint_from_git 端到端：真 git 仓里「坏夹具 rc=1 / 好夹具 rc=0 / 判不出 rc=2」。
    # 这是 --lint-git-ref 判真源那条链自己有没有断的自证（取内容那跳不在前两组里）。
    git_cases, gbad = selftest_lint_from_git()

    print(
        f"selftest: {len(cases) - bad}/{len(cases)} judge cases, "
        f"{len(transport) - tbad}/{len(transport)} transport cases, "
        f"{len(exit_cases) - ebad}/{len(exit_cases)} exit-code cases, "
        f"{len(lint_cases) - lbad}/{len(lint_cases)} dropin-lint cases, "
        f"{len(replay_cases) - rbad}/{len(replay_cases)} replay cases, "
        f"{len(judge_cases) - jbad}/{len(judge_cases)} replay-judge cases, "
        f"{len(timeout_cases) - tc_bad}/{len(timeout_cases)} timeout-path cases, "
        f"{len(ref_cases) - rfbad}/{len(ref_cases)} ref-spec cases, "
        f"{len(lint_rc_cases) - lrbad}/{len(lint_rc_cases)} lint-entry cases, "
        f"{len(path_cases) - pbad}/{len(path_cases)} dropin-path cases, "
        f"{git_cases - gbad}/{git_cases} lint-git-ref cases"
    )
    return 0 if (bad + tbad + ebad + lbad + rbad + jbad + tc_bad + rfbad + lrbad
                 + pbad + gbad) == 0 else 1


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--host", default=DEFAULT_HOST)
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument(
        "--lint-dropin", metavar="PATH", nargs="?", const=DROPIN_REL,
        help="装机前验这份 drop-in 真会等到 %s（不给路径时取 %s）" % (BIND_IP, DROPIN_REL),
    )
    ap.add_argument(
        "--lint-git-ref", metavar="REF:PATH", nargs="?", const=DEFAULT_GIT_REF + ":" + DROPIN_REL,
        help="判真源 ref 上那份（不给值时取 %s:%s）——判据是内容不是 grep" % (DEFAULT_GIT_REF, DROPIN_REL),
    )
    ap.add_argument(
        "--git-repo", metavar="PATH", default=None,
        help="--lint-git-ref 用的仓；默认 $FD_INFRA_DEPLOY，再退到 %s" % DEFAULT_GIT_REPO,
    )
    args = ap.parse_args()
    if args.selftest:
        return selftest()
    if args.lint_git_ref:
        repo = args.git_repo or os.environ.get("FD_INFRA_DEPLOY") or DEFAULT_GIT_REPO
        return lint_from_git(repo, args.lint_git_ref)
    if args.lint_dropin:
        return lint_dropin(resolve_dropin_arg(args.lint_dropin, os.getcwd(), os.path.exists))
    return check(args.host)


if __name__ == "__main__":
    sys.exit(main())
