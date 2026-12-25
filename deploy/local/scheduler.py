#!/usr/bin/env python3
"""crawl-local scheduler — 单机形态的 manifest 调度渲染器与内置循环。

同一个爬虫源在集群形态由 chart + CronJob 调度，在本地形态由本脚本调度：
读取 ``spiders/<src>/manifest.yaml`` 的 flat v2 字段，生成与集群 chart 同语义的
计划（源标识、schedule/timezone、limit、backoffLimit、writer cap、水位字段），
在到期时调用同一个胖 runner 可执行文件 ``fd-runner`` 落同一个 canonical schema。

设计要点：
- 零额外宿主依赖：跑在 runner 镜像里（该镜像自带 python3 / pyyaml / fd-runner）。
- 加源只写 manifest + 适配器：循环每次 tick 重新扫描 spiders 目录，不生成/注册
  每源 unit 文件，新增源在下一次 tick（默认 30s）自动出现。
- 语义对齐集群 chart（fd-infra-deploy/charts/fd-industry-cronjob）：
  - 缺省 limit=100、backoffLimit=1（未声明 backoff_limit）、timezone=Asia/Shanghai；
  - parked / enabled=false 视为停用；
  - limit >= 1000 时把 FD_WRITER_MAX_ITEMS 抬到 limit（与 chart 同上限）；
  - 调用参数 ``<source> --limit <limit> --window-auto``。
- 本脚本同时被 render parity 探针当作「本地渲染器」调用（--list --json），
  探针比较的对象是这里的真实计划，不是探针内重写的第二份规则。

Subcommands/options:
  --list                打印本地渲染计划 JSON（不执行、不落状态）
  --once                执行当前分钟到期的源一次后退出
  --loop                常驻循环（compose scheduler 服务默认）
  --dry-run             不真正调用 fd-runner，只打印到期计划
  --fail-on-error       某个源失败时退出码非零（--once 用）
  --now ISO8601         指定当前时间（测试用；带 offset 或按 UTC 解析）
  --sources-dir DIR     默认 FD_CONTENT_DIR 或 /content/spiders
  --state FILE          默认 LOCAL_SCHEDULER_STATE 或 /state/state.json
  --tick-seconds N      默认 LOCAL_SCHEDULER_TICK_SECONDS 或 30
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

DEFAULT_LIMIT = 100
DEFAULT_BACKOFF = 1
DEFAULT_TZ = "Asia/Shanghai"
WINDOW_AUTO = "--window-auto"
STATE_RETENTION_DAYS = 7


def _scalar(value):
    """Normalize a YAML scalar the way helm/manifest consumers see it."""
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value
    s = str(value).strip()
    if not s or s in ("null", "~"):
        return None
    # helm renders absent --set values as the literal "<no value>"
    if s == "<no value>":
        return None
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        s = s[1:-1]
    return s.strip()


def _as_bool(value) -> bool:
    v = _scalar(value)
    if isinstance(v, bool):
        return v
    if v is None:
        return False
    return str(v).strip().lower() in ("1", "true", "yes", "on")


def _as_int(value, default: int) -> int:
    v = _scalar(value)
    if v is None or v == "":
        return default
    try:
        return int(str(v).strip())
    except ValueError:
        return default


def _fallback_manifest(text: str) -> dict:
    """Minimal flat-YAML fallback when PyYAML is unavailable on the host."""
    out: dict = {}
    for raw in text.splitlines():
        line = raw.rstrip()
        if not line or line.lstrip().startswith("#") or line.startswith((" ", "\t", "-")):
            continue
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$", line)
        if not m:
            continue
        key, raw_val = m.group(1), m.group(2)
        # strip trailing comments that are outside quotes
        quote = None
        buf = []
        for ch in raw_val:
            if quote:
                buf.append(ch)
                if ch == quote:
                    quote = None
                continue
            if ch in ("'", '"'):
                quote = ch
                buf.append(ch)
            elif ch == "#":
                break
            else:
                buf.append(ch)
        val = "".join(buf).strip()
        if val.startswith("[") and val.endswith("]"):
            out[key] = [x.strip().strip("'\"") for x in val[1:-1].split(",") if x.strip()]
        elif val.lower() in ("true", "false"):
            out[key] = val.lower() == "true"
        else:
            out[key] = _scalar(val)
    return out


def load_manifest(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    try:
        import yaml  # type: ignore

        data = yaml.safe_load(text)
        return data if isinstance(data, dict) else {}
    except Exception:
        return _fallback_manifest(text)


def render_local_plan(manifest: dict, dirname: str) -> dict:
    """Render one manifest to the local scheduling plan.

    Kept as a pure function so parity probe / tests exercise the same rules the
    loop uses. Field names are aligned with the cluster CronJob model:
    source/schedule/timeZone/suspend/backoffLimit/limit/writerMaxItems.
    """
    source = _scalar(manifest.get("name")) or dirname
    schedule = _scalar(manifest.get("schedule")) or ""
    schedule_tz = _scalar(manifest.get("schedule_tz")) or DEFAULT_TZ
    parked = _as_bool(manifest.get("parked")) or (
        "enabled" in manifest and manifest.get("enabled") is not None and not _as_bool(manifest.get("enabled"))
    )
    limit = _as_int(manifest.get("limit"), DEFAULT_LIMIT)
    backoff_limit = _as_int(manifest.get("backoff_limit"), DEFAULT_BACKOFF)
    writer_max_items = limit if limit >= 1000 else None
    watermark_field = _scalar(manifest.get("data_period_field"))
    data_period = _scalar(manifest.get("data_period"))
    # 本地形态没有站点拓扑（chart 的 site 过滤是集群编排差异，不是业务语义）；
    # 调度只看 manifest.schedule 是否声明且未 park。
    enabled = bool(schedule) and not parked
    command = ["fd-runner", str(source), "--limit", str(limit), WINDOW_AUTO]
    return {
        "source": str(source),
        "enabled": enabled,
        "suspend": parked,
        "schedule": schedule,
        "timeZone": str(schedule_tz),
        "backoffLimit": backoff_limit,
        "limit": limit,
        "writerMaxItems": writer_max_items,
        "watermarkField": watermark_field,
        "dataPeriod": data_period,
        "command": command,
    }


def scan_plans(sources_dir: Path) -> list[dict]:
    spiders = sources_dir
    if (spiders / "spiders").is_dir():
        spiders = spiders / "spiders"
    plans: list[dict] = []
    if not spiders.is_dir():
        return plans
    for entry in sorted(spiders.iterdir(), key=lambda p: p.name):
        manifest_path = entry / "manifest.yaml"
        if not entry.is_dir() or not manifest_path.is_file():
            continue
        manifest = load_manifest(manifest_path)
        if not manifest:
            continue
        plans.append(render_local_plan(manifest, entry.name))
    return plans


# ── minimal 5-field cron matcher ─────────────────────────────────────────────

def _cron_field_values(spec: str, lo: int, hi: int) -> set[int]:
    values: set[int] = set()
    for part in spec.split(","):
        part = part.strip()
        if not part:
            raise ValueError("empty cron field")
        step = 1
        if "/" in part:
            part, step_s = part.split("/", 1)
            step = int(step_s)
            if step <= 0:
                raise ValueError("cron step must be positive")
        if part == "*":
            start, end = lo, hi
        elif "-" in part:
            a, b = part.split("-", 1)
            start, end = int(a), int(b)
        else:
            start = int(part)
            end = hi if step != 1 else start
        if start < lo or end > hi or start > end:
            raise ValueError(f"cron value out of range: {part}")
        values.update(range(start, end + 1, step))
    return values


def cron_matches(expr: str, moment: datetime) -> bool:
    """Match a standard 5-field cron expression (min hour dom month dow).

    Supports *, ranges, lists and /step; dow 0 and 7 both mean Sunday.
    When both day-of-month and day-of-week are restricted, either matching
    triggers (Vixie cron semantics), which is what people expect from
    ``0 1 3 * 1`` style schedules.
    """
    fields = expr.split()
    if len(fields) != 5:
        raise ValueError(f"invalid cron expression: {expr!r}")
    minute_f, hour_f, dom_f, month_f, dow_f = fields
    minute = int(moment.minute)
    hour = int(moment.hour)
    dom = int(moment.day)
    month = int(moment.month)
    # Python weekday(): Monday=0..Sunday=6 → cron Sunday=0..Saturday=6
    dow = (moment.weekday() + 1) % 7

    if minute not in _cron_field_values(minute_f, 0, 59):
        return False
    if hour not in _cron_field_values(hour_f, 0, 23):
        return False
    if month not in _cron_field_values(month_f, 1, 12):
        return False
    dom_ok = dom in _cron_field_values(dom_f, 1, 31)
    dow_vals = _cron_field_values(dow_f, 0, 7)
    if 7 in dow_vals:
        dow_vals.add(0)
    dow_ok = dow in dow_vals
    if dom_f.strip() != "*" and dow_f.strip() != "*":
        return dom_ok or dow_ok
    return dom_ok and dow_ok


def _moment_in_tz(moment: datetime, tz_name: str) -> datetime:
    try:
        tz = ZoneInfo(tz_name)
    except Exception:
        tz = ZoneInfo(DEFAULT_TZ)
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=timezone.utc)
    return moment.astimezone(tz)


def due_plans(plans: list[dict], now: datetime) -> list[dict]:
    due: list[dict] = []
    for plan in plans:
        if not plan.get("enabled"):
            continue
        local_now = _moment_in_tz(now, plan.get("timeZone") or DEFAULT_TZ)
        try:
            if cron_matches(plan["schedule"], local_now):
                due.append(plan)
        except ValueError as exc:
            print(f"scheduler: skip {plan['source']}: {exc}", file=sys.stderr)
    return due


def _state_key(plan: dict, now: datetime) -> str:
    local_now = _moment_in_tz(now, plan.get("timeZone") or DEFAULT_TZ)
    return f"{plan['source']}@{local_now.strftime('%Y-%m-%dT%H:%M')}"


def load_state(path: Path) -> dict:
    if not path.is_file():
        return {"runs": {}}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("runs"), dict):
            return data
    except Exception:
        pass
    return {"runs": {}}


def save_state(path: Path, state: dict, now: datetime) -> None:
    cutoff = now - timedelta(days=STATE_RETENTION_DAYS)
    runs = state.get("runs", {})
    kept = {}
    for key, meta in runs.items():
        try:
            when = datetime.fromisoformat(str(meta.get("at")))
            if when.tzinfo is None:
                when = when.replace(tzinfo=timezone.utc)
            if when < cutoff:
                continue
        except Exception:
            pass
        kept[key] = meta
    state["runs"] = kept
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(state, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
    os.replace(tmp, path)


def run_source(plan: dict, env: dict[str, str]) -> int:
    run_env = dict(env)
    run_env["FD_CONTENT_DIR"] = env.get("FD_CONTENT_DIR", "/content/spiders")
    run_env["FD_UNIVERSE_DIR"] = env.get("FD_UNIVERSE_DIR", "/content/universes")
    if plan.get("writerMaxItems"):
        run_env["FD_WRITER_MAX_ITEMS"] = str(plan["writerMaxItems"])
    else:
        run_env.pop("FD_WRITER_MAX_ITEMS", None)
    # backoffLimit 语义与 k8s Job 对齐：失败后最多重试 backoffLimit 次。
    attempts = 1 + max(0, int(plan.get("backoffLimit") or 0))
    rc = 1
    for attempt in range(1, attempts + 1):
        print(
            f"scheduler: run {plan['source']} (attempt {attempt}/{attempts}): {' '.join(plan['command'])}",
            flush=True,
        )
        try:
            proc = subprocess.run(plan["command"], env=run_env, check=False)
            rc = proc.returncode
        except FileNotFoundError as exc:
            print(f"scheduler: fd-runner not found: {exc}", file=sys.stderr, flush=True)
            rc = 127
        if rc == 0:
            return 0
        if attempt < attempts:
            time.sleep(min(10, attempt))
    return rc


def cmd_list(args) -> int:
    sources_dir = Path(args.sources_dir)
    plans = scan_plans(sources_dir)
    print(json.dumps(plans, ensure_ascii=False, indent=2, sort_keys=True))
    return 0


def cmd_once(args) -> int:
    now = _parse_now(args.now)
    sources_dir = Path(args.sources_dir)
    state_path = Path(args.state)
    state = load_state(state_path)
    plans = scan_plans(sources_dir)
    due = due_plans(plans, now)
    failures = 0
    for plan in due:
        key = _state_key(plan, now)
        if key in state["runs"]:
            continue
        if args.dry_run:
            print(f"DUE {plan['source']} {' '.join(plan['command'])}", flush=True)
            continue
        rc = run_source(plan, dict(os.environ))
        state["runs"][key] = {
            "source": plan["source"],
            "rc": rc,
            "at": now.isoformat(),
            "command": plan["command"],
        }
        save_state(state_path, state, now)
        if rc != 0:
            failures += 1
    return 1 if (failures and args.fail_on_error) else 0


def _parse_now(value: str | None) -> datetime:
    if not value:
        return datetime.now(timezone.utc)
    s = value.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    dt = datetime.fromisoformat(s)
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="crawl-local manifest scheduler")
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--list", action="store_true", help="print local render plans as JSON")
    mode.add_argument("--once", action="store_true", help="run sources due at --now once")
    mode.add_argument("--loop", action="store_true", help="scan and run forever")
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--fail-on-error", action="store_true")
    ap.add_argument("--now", default=None)
    ap.add_argument("--sources-dir", default=os.environ.get("FD_CONTENT_DIR", "/content/spiders"))
    ap.add_argument(
        "--state",
        default=os.environ.get("LOCAL_SCHEDULER_STATE", "/state/state.json"),
    )
    ap.add_argument(
        "--tick-seconds",
        type=float,
        default=float(os.environ.get("LOCAL_SCHEDULER_TICK_SECONDS", "30")),
    )
    args = ap.parse_args(argv)
    if args.list:
        return cmd_list(args)
    if args.once:
        return cmd_once(args)
    if args.loop:
        print(
            f"scheduler: loop started sources_dir={args.sources_dir} tick={args.tick_seconds}s",
            flush=True,
        )
        while True:
            args.now = None
            try:
                cmd_once(args)
            except Exception as exc:  # noqa: BLE001 - loop must survive transient errors
                print(f"scheduler: tick failed: {exc}", file=sys.stderr, flush=True)
            time.sleep(max(1.0, args.tick_seconds))
    # default: behave like --once (operator-friendly)
    return cmd_once(args)


if __name__ == "__main__":
    raise SystemExit(main())