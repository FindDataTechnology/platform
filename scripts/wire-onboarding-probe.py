#!/usr/bin/env python3
"""Real-execution probe for fd-wire safe self-serve onboarding (idempotent re-entry).

us-wp-safe-self-serve-onboarding A1/A2 (change wire-platform-safe-onboarding-evidence).
Loads fd-wire's real onboarding implementation (cell-manager + console first-login
onboarding) against offline fakes (FakeDriver / FakeRegistryClient / stub key channel /
temporary sqlite platform DB):

  A1  Re-running onboarding for the same customer_id:
        - cell provision is a no-op: one container, one registry entry, same volume/env/mounts
        - grant is an idempotent upsert: same scope / visibility / allowed_groups / caller-map
        - re-entry never touches the key channel: existing key_id stays recorded and is
          never revoked; console first-login onboarding re-run and minted-breakpoint retry
          return key_once=None and never mint a second key (no key rotation)
        - self-serve runner re-run on an ACTIVE cell skips provision/grant
  A2  Invalid customer_id (non-alnum start / charset outside [A-Za-z0-9._-] / >64 chars)
      is rejected with an explicit reason before any resource is created: no container,
      no volume, no state record, no registry entry/scope/caller-map, no key minted;
      audit rows are error-only, never a half-open cell.

Prints one JSON line on stdout; exits 0 only when every assertion holds.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace


def _prepend(path: Path) -> None:
    text = str(path)
    if text not in sys.path:
        sys.path.insert(0, text)


class StubKeyChannel:
    """PatchKeyChannel stub: records mint/revoke calls, returns deterministic key."""

    def __init__(self) -> None:
        self.mint_calls: list[dict] = []
        self.revoke_calls: list[dict] = []

    def mint(self, *, sub, groups, name):
        self.mint_calls.append({"sub": sub, "groups": list(groups), "name": name})
        n = len(self.mint_calls)
        return {"key_id": f"kid-{n}", "key": f"wgk-probe-{n}"}

    def revoke(self, *, sub, groups, key_id):
        self.revoke_calls.append({"sub": sub, "groups": list(groups), "key_id": key_id})
        return "revoked"


def _cell_env(home: Path, *, identity: dict | None = None, runner: bool = False) -> dict[str, str]:
    env = {
        "CELL_MANAGER_HOME": str(home),
        "CELL_IMAGE": "fd-wire/cell-daas:test",
        "CELL_GATEWAY_URL": "https://wire.example.test/mcp",
        "CELL_REGISTRY_URL": "https://registry.example.test",
        "CELL_DRIVER": "fake",
        "CELL_REGISTRY_MODE": "fake",
        "CELL_CUSTOMER_IDENTITY_MAP": json.dumps(
            identity or {"acme": {"username": "acme-user", "sub2api_user_id": "701"}}
        ),
    }
    if runner:
        env.update(
            {
                "FD_WIRE_INTERNAL_URL": "https://wire-api.example.test",
                "FD_WIRE_INTERNAL_TOKEN": "tok-123",
                "FD_WIRE_RELAY_HOST": "<relay-host>",
                "FD_WIRE_RELAY_PORT_BASE": "18005",
            }
        )
    return env


def scenario_a1(repo: Path, tmp: Path) -> dict:
    _prepend(repo / "cell-manager")
    _prepend(repo / "api")

    from cell_manager import (
        ACTIVE,
        AuditLog,
        CellGrant,
        CellManager,
        CellManagerConfig,
        FakeDriver,
        FakeRegistryClient,
        StateStore,
    )
    from cell_manager import runner
    from cell_manager.registry.base import ServerEntry

    class OverwriteFakeRegistry(FakeRegistryClient):
        """runner 视角：允许同 path 换 target 重注册（生产 PATCH overwrite=true 语义）。"""

        def register(self, entry: ServerEntry) -> None:
            existing = self.entry(entry.path)
            if existing is not None and existing.target_url != entry.target_url:
                self.unregister(entry.path)
            super().register(entry)

    class FakeTaskClient:
        def __init__(self, tasks: list) -> None:
            self._queue = list(tasks)
            self.results: list[dict] = []

        def claim_next(self):
            return self._queue.pop(0) if self._queue else None

        def post_result(self, task_id: int, **payload) -> None:
            self.results.append({"task_id": task_id, **payload})

    # ------------------------------------------------------------------
    # 1) Operator onboarding: provision + grant + mint once, then rerun.
    # ------------------------------------------------------------------
    home = tmp / "cell-home"
    config = CellManagerConfig.from_env(env=_cell_env(home))
    driver = FakeDriver()
    registry = FakeRegistryClient()
    key_channel = StubKeyChannel()
    manager = CellManager(driver=driver, registry=registry, config=config)
    grant_face = CellGrant(registry=registry, config=config, key_channel=key_channel)
    state = StateStore(config.state_file)
    audit = AuditLog(config.audit_log)

    name = config.container_name("acme")
    first = manager.provision("acme")
    if first.state != ACTIVE:
        raise AssertionError(f"first provision must reach active, got {first.state!r}")
    g1 = grant_face.grant("acme")
    m1 = grant_face.mint_customer_key("acme")
    if len(key_channel.mint_calls) != 1 or not m1["key"].startswith("wgk-"):
        raise AssertionError(f"first onboarding must mint exactly one wgk- key, got {m1!r}")

    record1 = state.get("acme")
    if record1 is None or record1.get("customer_key_ids") != [m1["key_id"]]:
        raise AssertionError(f"key_id must be recorded in cell state, got {record1!r}")

    info1 = driver.inspect(name)
    entry1 = registry.entry(name)
    scope1 = registry.scope(config.scope_name("acme"))
    caller_map1 = dict(registry.caller_map)
    if entry1 is None or entry1.visibility != "group-restricted" or entry1.allowed_groups != (
        "wire-cust-acme",
    ):
        raise AssertionError(f"grant must register group-restricted entry, got {entry1!r}")
    if scope1 is None or scope1.server != name or scope1.group != "wire-cust-acme":
        raise AssertionError(f"grant must upsert cell scope, got {scope1!r}")
    if caller_map1 != {"acme-user": "701"}:
        raise AssertionError(f"grant must write caller preflight map, got {caller_map1!r}")
    if g1.get("preflight_map", {}).get("status") != "written":
        raise AssertionError(f"grant detail must report preflight map written, got {g1!r}")
    if not (Path(first.volume_path) / "daas.db").is_file():
        raise AssertionError(f"cell volume daas.db missing at {first.volume_path}")

    audit_text1 = audit.path.read_text(encoding="utf-8")
    state_text1 = config.state_file.read_text(encoding="utf-8")
    if m1["key"] in audit_text1 or m1["key"] in state_text1:
        raise AssertionError("plaintext key leaked into audit log or state bookkeeping")

    # ---- rerun onboarding for the same customer_id --------------------
    creates_before = driver.call_count("create", name)
    registers_before = registry.calls.count(("register", name))
    mint_calls_before = len(key_channel.mint_calls)

    second = manager.provision("acme")
    g2 = grant_face.grant("acme")

    if second != first:
        raise AssertionError(f"rerun provision must return the same cell status: {first!r} vs {second!r}")
    if driver.call_count("create", name) != creates_before or len(driver.names) != 1:
        raise AssertionError(
            f"rerun must not create a new container (creates={driver.call_count('create', name)}, names={driver.names!r})"
        )
    if registry.calls.count(("register", name)) != registers_before + 1:
        # grant re-registers the same path once (idempotent overwrite); provision must not register again
        raise AssertionError(
            f"rerun registry register count unexpected: {registry.calls.count(('register', name))}"
        )
    info2 = driver.inspect(name)
    if info2 != info1:
        raise AssertionError(f"rerun must keep the same container spec: {info1!r} vs {info2!r}")
    if registry.entry(name) != entry1:
        raise AssertionError(
            f"rerun must preserve the registry entry: {entry1!r} vs {registry.entry(name)!r}"
        )
    if registry.scope(config.scope_name("acme")) != scope1:
        raise AssertionError("rerun must preserve the scope document")
    if registry.caller_map != caller_map1:
        raise AssertionError(f"rerun must preserve the caller map: {caller_map1!r} vs {registry.caller_map!r}")
    if g2.get("preflight_map", {}).get("status") != "written":
        raise AssertionError(f"rerun grant detail unexpected: {g2!r}")
    if len(key_channel.mint_calls) != mint_calls_before or key_channel.revoke_calls:
        raise AssertionError(
            "re-entry must not mint or revoke any key "
            f"(mint calls={len(key_channel.mint_calls)}, revoke calls={key_channel.revoke_calls!r})"
        )
    record2 = state.get("acme")
    if record2 is None or record2.get("customer_key_ids") != [m1["key_id"]]:
        raise AssertionError(f"existing key_id must stay recorded unchanged, got {record2!r}")
    if not (Path(first.volume_path) / "daas.db").is_file():
        raise AssertionError("rerun must keep the cell volume intact")

    # ------------------------------------------------------------------
    # 2) Self-serve runner re-run on an already ACTIVE cell.
    # ------------------------------------------------------------------
    runner_home = tmp / "runner-home"
    runner_config = CellManagerConfig.from_env(env=_cell_env(runner_home, runner=True))
    runner_driver = FakeDriver()
    runner_registry = OverwriteFakeRegistry()
    runner_manager = CellManager(driver=runner_driver, registry=runner_registry, config=runner_config)
    runner_grant = CellGrant(
        registry=runner_registry, config=runner_config, key_channel=StubKeyChannel()
    )
    runner_audit = AuditLog(runner_config.audit_log)
    relay = lambda cfg, customer_id, container_name: cfg.relay_target_url(customer_id)  # noqa: E731

    client = FakeTaskClient(
        tasks=[
            runner.ProvisionTask(id=1, customer_id="acme"),
            runner.ProvisionTask(id=2, customer_id="acme"),
        ]
    )
    r1 = runner.run_once(
        manager=runner_manager,
        grant_face=runner_grant,
        client=client,
        config=runner_config,
        registry=runner_registry,
        relay=relay,
        audit=runner_audit,
    )
    if r1.get("state") != "done":
        raise AssertionError(f"runner first run must finish done, got {r1!r}")
    runner_info1 = runner_driver.inspect("fd-wire-cell-acme")
    upserts_first = runner_registry.calls.count(("upsert_scope", "mcp-wire-cell-acme"))
    if upserts_first != 1:
        raise AssertionError(f"runner first run must grant once, upsert_scope calls={upserts_first}")

    r2 = runner.run_once(
        manager=runner_manager,
        grant_face=runner_grant,
        client=client,
        config=runner_config,
        registry=runner_registry,
        relay=relay,
        audit=runner_audit,
    )
    if r2.get("state") != "done":
        raise AssertionError(f"runner rerun must finish done, got {r2!r}")
    steps2 = [step["step"] for step in client.results[-1]["steps"]]
    if steps2 != ["status", "relay", "registry"]:
        raise AssertionError(f"runner rerun must skip provision/grant, got steps={steps2!r}")
    if not client.results[-1]["steps"][0]["detail"].startswith("already active"):
        raise AssertionError(f"runner rerun status detail unexpected: {client.results[-1]['steps'][0]!r}")
    if runner_driver.call_count("create", "fd-wire-cell-acme") != 1:
        raise AssertionError(
            f"runner rerun must not create another container: calls={runner_driver.calls!r}"
        )
    if runner_registry.calls.count(("upsert_scope", "mcp-wire-cell-acme")) != 1:
        raise AssertionError("runner rerun must not rebuild the scope document")
    if runner_driver.inspect("fd-wire-cell-acme") != runner_info1:
        raise AssertionError("runner rerun must keep the same container spec")
    r_entry = runner_registry.entry("fd-wire-cell-acme")
    if r_entry is None or r_entry.visibility != "group-restricted" or r_entry.allowed_groups != (
        "wire-cust-acme",
    ):
        raise AssertionError(f"runner rerun must preserve cell visibility/groups, got {r_entry!r}")

    # ------------------------------------------------------------------
    # 3) Console first-login onboarding: repeat + minted-breakpoint retry never re-mint.
    # ------------------------------------------------------------------
    db_dir = tmp / "platform-db"
    db_dir.mkdir(parents=True, exist_ok=True)
    db_url = f"sqlite:///{db_dir / 'platform.db'}"
    for key in ("FD_WIRE_DATABASE_URL", "FD_WIRE_ADMIN_DATABASE_URL", "BILLING_DATABASE_URL"):
        os.environ[key] = db_url
    os.environ["CELL_REGISTRY_TOKEN"] = ""
    os.environ["FD_WIRE_BOOT_AUTO_CREATE_TABLES"] = "1"
    os.environ["FD_WIRE_ADMIN_AUTO_CREATE_TABLES"] = "1"
    os.environ["FD_WIRE_CONSOLE_AUTO_CREATE_TABLES"] = "1"

    from sqlalchemy import create_engine, select
    from sqlalchemy.orm import Session
    from sqlalchemy.pool import StaticPool

    from fd_wire_api.admin.db import AdminBase, reset_admin_runtime
    from fd_wire_api.billing import Base as BillingBase, seed_plans
    from fd_wire_api.billing.models import Customer, Plan
    from fd_wire_api.console import reset_console_runtime
    from fd_wire_api.console.models import ConsoleBase, ConsoleOnboarding
    from fd_wire_api.console.onboarding import onboard_console_customer

    reset_admin_runtime()
    reset_console_runtime()
    engine = create_engine(
        db_url, connect_args={"check_same_thread": False}, poolclass=StaticPool
    )
    AdminBase.metadata.create_all(engine)
    BillingBase.metadata.create_all(engine)
    ConsoleBase.metadata.create_all(engine)

    class StubSub2Api:
        def __init__(self) -> None:
            self.users: dict[str, dict] = {}

        def find_user_by_email(self, email: str):
            for uid, user in self.users.items():
                if user["email"] == email:
                    return SimpleNamespace(id=uid, **user)
            return None

        def create_user(self, *, email, password, username, notes, idempotency_key):
            uid = f"sub2api-user-{len(self.users) + 1}"
            self.users[uid] = {"email": email, "username": username}
            return SimpleNamespace(id=uid)

    class StubRegistryFace:
        def __init__(self) -> None:
            self.caller_map: dict[str, str] = {}
            self.cell_grants: list[dict] = []

        def write_caller_map(self, username: str, value: str) -> None:
            self.caller_map[username] = value

        def grant_cell_face(self, **kwargs) -> None:
            self.cell_grants.append(kwargs)

    sub2api = StubSub2Api()
    face = StubRegistryFace()
    mint = StubKeyChannel()

    with Session(engine) as sess:
        seed_plans(sess)
        sess.commit()

        o1 = onboard_console_customer(
            sess,
            sub2api,
            sub="sub-acme",
            display_name="acme@example.com",
            mint_channel=mint,
            registry_face=face,
        )
        if o1.key_once is None or not o1.key_once.startswith("wgk-"):
            raise AssertionError(f"first console onboarding must deliver a wgk- key_once, got {o1.key_once!r}")
        if len(mint.mint_calls) != 1:
            raise AssertionError(f"first console onboarding must mint once, got {mint.mint_calls!r}")
        first_key_once = o1.key_once
        first_customer_id = o1.customer.id
        caller_map_first = dict(face.caller_map)
        if caller_map_first != {"sub-acme": "sub2api-user-1"}:
            raise AssertionError(f"console onboarding caller-map unexpected: {caller_map_first!r}")

        o2 = onboard_console_customer(
            sess,
            sub2api,
            sub="sub-acme",
            display_name="acme@example.com",
            mint_channel=mint,
            registry_face=face,
        )
        if o2.key_once is not None:
            raise AssertionError(f"console onboarding rerun must return key_once=None, got {o2.key_once!r}")
        if o2.customer.id != first_customer_id:
            raise AssertionError("console onboarding rerun must reuse the same customer row")
        if len(mint.mint_calls) != 1 or mint.revoke_calls:
            raise AssertionError(
                f"console onboarding rerun must not mint/revoke keys: mint={mint.mint_calls!r} revoke={mint.revoke_calls!r}"
            )
        if len(sub2api.users) != 1:
            raise AssertionError(f"console onboarding rerun must not create another sub2api user: {sub2api.users!r}")
        if face.caller_map != caller_map_first:
            raise AssertionError(f"console onboarding rerun must keep caller-map: {caller_map_first!r} vs {face.caller_map!r}")

        row = sess.execute(
            select(ConsoleOnboarding).where(ConsoleOnboarding.logto_sub == "sub-acme")
        ).scalar_one()
        if row.status != "done" or row.key_id != "kid-1":
            raise AssertionError(f"console onboarding row unexpected: status={row.status!r} key_id={row.key_id!r}")
        if first_key_once in json.dumps(
            {"row": row.key_id, "status": row.status, "customer": first_customer_id}
        ):
            raise AssertionError("plaintext key must not be stored in onboarding bookkeeping")

        # minted breakpoint: key already minted before a crash; retry must never re-mint.
        plan = sess.execute(select(Plan).where(Plan.code == "free")).scalar_one()
        break_customer = Customer(
            name="break@example.com",
            sub2api_user_id="sub2api-break",
            plan_id=plan.id,
        )
        sess.add(break_customer)
        sess.flush()
        sess.add(
            ConsoleOnboarding(
                logto_sub="sub-break",
                customer_id=break_customer.id,
                status="minted",
                key_id="kid-existing",
            )
        )
        sess.commit()

    break_mint = StubKeyChannel()
    with Session(engine) as sess:
        ob = onboard_console_customer(
            sess,
            sub2api,
            sub="sub-break",
            display_name="break@example.com",
            mint_channel=break_mint,
            registry_face=face,
        )
        if ob.key_once is not None:
            raise AssertionError(f"minted breakpoint retry must return key_once=None, got {ob.key_once!r}")
        if break_mint.mint_calls or break_mint.revoke_calls:
            raise AssertionError(
                f"minted breakpoint retry must not re-mint or revoke keys: {break_mint.mint_calls!r}"
            )
        break_row = sess.execute(
            select(ConsoleOnboarding).where(ConsoleOnboarding.logto_sub == "sub-break")
        ).scalar_one()
        if break_row.status != "done" or break_row.key_id != "kid-existing":
            raise AssertionError(
                f"minted breakpoint row must keep key_id and finish done: status={break_row.status!r} key_id={break_row.key_id!r}"
            )
        break_customer = sess.get(Customer, break_row.customer_id)
        if break_customer is None or break_customer.logto_sub != "sub-break":
            raise AssertionError("minted breakpoint retry must finish the customer mapping")

    # plaintext key must not be persisted in the platform DB files.
    for path in db_dir.rglob("*"):
        if path.is_file():
            if first_key_once.encode() in path.read_bytes():
                raise AssertionError(f"plaintext key leaked into platform DB file {path.name}")

    return {
        "scenario": "A1",
        "ok": True,
        "detail": (
            "同 customer_id 重跑：容器恰 1 个且规格不变；授权 scope/条目可见性/组/预检映射原样；"
            "key 通道零新增铸/吊（key_id 保留）；runner ACTIVE 短路跳过 provision/grant；"
            "控制台首登开户重跑与 minted 断点续作均不重复铸 key（key_once=None）"
        ),
        "container": name,
        "container_create_calls": driver.call_count("create", name),
        "key_ids": record2.get("customer_key_ids"),
        "mint_calls": len(key_channel.mint_calls),
        "console_mint_calls": len(mint.mint_calls),
        "runner_rerun_steps": steps2,
    }


def scenario_a2(repo: Path, tmp: Path) -> dict:
    _prepend(repo / "cell-manager")
    from cell_manager import (
        CellGrant,
        CellManager,
        CellManagerConfig,
        FakeDriver,
        FakeRegistryClient,
        InvalidCustomerIdError,
        StateStore,
    )
    from cell_manager.config import validate_customer_id

    boundary_ok = ["a", "0acme", "Acme.Co-1_2", "x" * 64, "A" + "b" * 63]
    for good in boundary_ok:
        if validate_customer_id(good) != good:
            raise AssertionError(f"valid customer_id must be accepted unchanged: {good!r}")

    groups = {
        "non_alnum_start": ["-acme", "_acme", ".acme", " acme", "../escape", "/abs/x", ".", ".."],
        "charset": ["acme corp", "a/b", "acme@corp", "acme:1", "acmé", "客户", "a\\b", "acme#1"],
        "too_long": ["a" * 65, "b" * 80, "A" + "b" * 64],
        "empty": [""],
    }

    home = tmp / "a2-home"
    config = CellManagerConfig.from_env(env=_cell_env(home))
    driver = FakeDriver()
    registry = FakeRegistryClient()
    key_channel = StubKeyChannel()
    manager = CellManager(driver=driver, registry=registry, config=config)
    grant_face = CellGrant(registry=registry, config=config, key_channel=key_channel)
    state = StateStore(config.state_file)

    tested: list[str] = []
    for group, ids in groups.items():
        for bad in ids:
            tested.append(bad)
            for label, action in (
                ("provision", lambda cid=bad: manager.provision(cid)),
                ("grant", lambda cid=bad: grant_face.grant(cid)),
                ("mint-key", lambda cid=bad: grant_face.mint_customer_key(cid)),
            ):
                try:
                    action()
                except InvalidCustomerIdError as exc:
                    message = str(exc)
                    if "invalid customer_id" not in message:
                        raise AssertionError(
                            f"{label}({bad!r}) rejection must name invalid customer_id, got: {message}"
                        )
                    if "must match" not in message or "[A-Za-z0-9][A-Za-z0-9._-]{0,63}" not in message:
                        raise AssertionError(
                            f"{label}({bad!r}) rejection must state the whitelist reason, got: {message}"
                        )
                    if "alnum start" not in message:
                        raise AssertionError(
                            f"{label}({bad!r}) rejection must explain alnum start rule, got: {message}"
                        )
                except Exception as exc:  # noqa: BLE001
                    raise AssertionError(
                        f"{label}({bad!r}) must fail with InvalidCustomerIdError, got {type(exc).__name__}: {exc}"
                    )
                else:
                    raise AssertionError(f"{label}({bad!r}) must be rejected, but succeeded")

    # No half-open state after every rejected attempt.
    if driver.names:
        raise AssertionError(f"rejected onboarding must not create containers: {driver.names!r}")
    if any(op == "create" for op, _ in driver.calls):
        raise AssertionError(f"rejected onboarding must not call driver.create: {driver.calls!r}")
    if registry.paths or registry.scope_names or registry.caller_map or registry.calls:
        raise AssertionError(
            "rejected onboarding must not touch registry "
            f"(paths={registry.paths!r}, scopes={registry.scope_names!r}, "
            f"caller_map={registry.caller_map!r}, calls={registry.calls!r})"
        )
    if state.all_cells():
        raise AssertionError(f"rejected onboarding must not write cell state: {state.all_cells()!r}")
    if config.data_root.exists() and any(config.data_root.iterdir()):
        raise AssertionError(
            f"rejected onboarding must not create volume dirs: {list(config.data_root.iterdir())!r}"
        )
    if key_channel.mint_calls or key_channel.revoke_calls:
        raise AssertionError(
            f"rejected onboarding must not mint/revoke keys: {key_channel.mint_calls!r}"
        )
    audit_rows = []
    if config.audit_log.exists():
        audit_rows = [
            json.loads(line)
            for line in config.audit_log.read_text(encoding="utf-8").splitlines()
            if line.strip()
        ]
    if not audit_rows:
        raise AssertionError("rejected onboarding attempts must be audited")
    for row in audit_rows:
        if row.get("result") != "error":
            raise AssertionError(f"rejected onboarding audit must be error-only, got {row!r}")
        if row.get("detail", {}).get("type") != "InvalidCustomerIdError":
            raise AssertionError(f"rejected onboarding audit detail unexpected: {row!r}")

    # CLI end-to-end: invalid id exits 1 with explicit reason, home stays empty.
    cli_home = tmp / "cli-home"
    cli_env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith("CELL_")
    }
    cli_env.update(
        {
            "CELL_DRIVER": "fake",
            "CELL_REGISTRY_MODE": "fake",
            "CELL_MANAGER_HOME": str(cli_home),
            "PYTHONPATH": str(repo / "cell-manager"),
            "PYTHONDONTWRITEBYTECODE": "1",
        }
    )
    for subcmd in ("provision", "mint-key"):
        proc = subprocess.run(
            [sys.executable, "-m", "cell_manager", subcmd, "../escape"],
            cwd=str(repo / "cell-manager"),
            env=cli_env,
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.returncode != 1:
            raise AssertionError(
                f"CLI {subcmd} with invalid id must exit 1, got {proc.returncode}: {proc.stdout} {proc.stderr}"
            )
        try:
            payload = json.loads(proc.stdout)
        except json.JSONDecodeError as exc:
            raise AssertionError(f"CLI {subcmd} output must be JSON: {proc.stdout!r}") from exc
        err = payload.get("error") or {}
        if payload.get("ok") is not False or err.get("type") != "InvalidCustomerIdError":
            raise AssertionError(f"CLI {subcmd} error payload unexpected: {payload!r}")
        if "invalid customer_id" not in str(err.get("message")) or "alnum start" not in str(
            err.get("message")
        ):
            raise AssertionError(f"CLI {subcmd} rejection must state the reason: {err.get('message')!r}")

    cli_state = StateStore(cli_home / "state" / "cells.json")
    if cli_state.all_cells():
        raise AssertionError("CLI invalid attempts must not leave cell state")
    cli_volumes = cli_home / "volumes"
    if cli_volumes.exists() and any(cli_volumes.iterdir()):
        raise AssertionError(f"CLI invalid attempts must not create volumes: {list(cli_volumes.iterdir())!r}")

    return {
        "scenario": "A2",
        "ok": True,
        "detail": (
            "非法 customer_id（非字母数字开头 / 字符集越界 / 超过 64 位 / 空）在三入口"
            "（provision/grant/mint-key）与 CLI 子进程均被拒并给出白名单原因；"
            "零容器/零卷/零状态/零 registry 写入/零铸 key，审计仅 error 行"
        ),
        "rejected_count": len(tested),
        "boundary_accepted": boundary_ok,
        "audit_error_rows": len(audit_rows),
    }


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: wire-onboarding-probe.py <fd-wire-root> <A1|A2>", file=sys.stderr)
        return 2
    repo = Path(sys.argv[1]).resolve()
    scenario = sys.argv[2]
    if scenario not in ("A1", "A2"):
        print(json.dumps({"ok": False, "error": f"unknown scenario {scenario}"}, ensure_ascii=False))
        return 2
    tmp_root = Path(tempfile.mkdtemp(prefix="wire-onboarding-probe-"))
    try:
        if scenario == "A1":
            out = scenario_a1(repo, tmp_root)
        else:
            out = scenario_a2(repo, tmp_root)
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except AssertionError as exc:
        print(json.dumps({"ok": False, "scenario": scenario, "error": str(exc)}, ensure_ascii=False))
        return 1
    except Exception as exc:  # noqa: BLE001
        print(
            json.dumps(
                {"ok": False, "scenario": scenario, "error": f"{type(exc).__name__}: {exc}"},
                ensure_ascii=False,
            )
        )
        return 1
    finally:
        shutil.rmtree(tmp_root, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())