#!/usr/bin/env python3
"""Real-execution probe for wire tenant isolation (us-wp-tenant-isolation A1/A2).

change: wire-platform-tenant-isolation-evidence

Drives the real implementation on both sides of the wire entry:

* fd-wire ``cell-manager``: provisions two customer cells (A/``acme`` and
  B/``globex``) with the real ``CellManager`` (FakeDriver: no docker/network)
  and runs ``CellGrant.grant`` through the real ``HttpRegistryClient`` payload
  builders, capturing the actual scope/register requests it sends.
* fd-mcp-registry: builds an in-memory scope repository from those captured
  scope documents plus the shared ``mcp-business-wire-execute`` scope, then:

  A1  resolves A's key groups through the real ``map_cognito_groups_to_scopes``
      + ``_derive_user_context`` and lists ``GET /api/servers`` through the
      real FastAPI app (``registry.main.app``) backed by the real
      ``ServerService.get_all_servers_with_permissions`` filtering.
      Asserts only shared business surface + A's own cell are listed; B's
      cell never appears in the response.
  A2  authenticates A's real ``wgk-`` key through the real auth_server
      ``/validate`` endpoint (patch-key branch + ``validate_server_tool_access``)
      against B's cell endpoint. Asserts 403 with no B data; own cell and
      shared business surface 200. Also checks B -> A is denied symmetrically.

Prints one JSON line on stdout; exits 0 only when every assertion holds.
"""

from __future__ import annotations

import asyncio
import io
import json
import logging
import os
import shutil
import sys
import tempfile
from contextlib import redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from urllib.parse import parse_qs

logging.disable(logging.CRITICAL)

os.environ.setdefault("SECRET_KEY", "test-secret-key-for-testing-only-do-not-use-in-production")
os.environ.setdefault(
    "AUTH_SERVER_NGINX_MARKER_SECRET", "test-marker-secret-for-testing-only-do-not-use"
)
os.environ.setdefault("STORAGE_BACKEND", "mongodb-ce")
os.environ.setdefault("DOCUMENTDB_HOST", "localhost")
os.environ.setdefault("DOCUMENTDB_PORT", "27017")
os.environ.setdefault("REGISTRATION_GATE_ENABLED", "false")
os.environ.setdefault(
    "SSRF_ALLOWED_HOSTS",
    "localhost,127.0.0.1,mcp.finddatatech.cloud,example.com,registry.example.test,"
    "fd-find-data-business-mcp,fd-wire-cell-acme,fd-wire-cell-globex",
)

#: Shared business surface scope document (fd-wire docs/registry-requirements.md R1):
#: wire-customers maps to mcp-business-wire-execute, whose server_access only
#: allows fd-find-data-business-mcp (no cell entries).
SHARED_SCOPE_DOC = {
    "_id": "mcp-business-wire-execute",
    "server_access": [
        {"server": "fd-find-data-business-mcp", "methods": ["all"], "tools": ["all"]}
    ],
    "group_mappings": ["wire-customers"],
    "ui_permissions": {"list_service": ["fd-find-data-business-mcp"]},
}

B_SECRET_MARKER = "GLOBEX-CELL-ONLY-SECRET-DATA"


class FakeScopeRepo:
    """In-memory scope repository mirroring the registry DocumentDB contract."""

    def __init__(self, docs: dict[str, dict]):
        self.docs = docs

    async def get_all_group_mappings(self):
        return {sid: list(d.get("group_mappings", [])) for sid, d in self.docs.items()}

    async def get_group_mappings_bulk(self, groups):
        out: list[str] = []
        wanted = set(groups)
        for sid, doc in self.docs.items():
            if set(doc.get("group_mappings", [])) & wanted and sid not in out:
                out.append(sid)
        return out

    @staticmethod
    def _flatten(doc):
        rules: list[dict] = []
        for entry in doc.get("server_access", []):
            if not isinstance(entry, dict):
                continue
            if "access_rules" in entry:
                rules.extend(entry["access_rules"])
            elif "server" in entry or "agent" in entry:
                rules.append(entry)
        return rules

    async def get_server_scopes(self, scope_name):
        return self._flatten(self.docs.get(scope_name, {}))

    async def get_server_scopes_bulk(self, names):
        out = {}
        for name in names:
            rules = self._flatten(self.docs.get(name, {}))
            if rules:
                out[name] = rules
        return out

    async def get_ui_scopes(self, name):
        return self.docs.get(name, {}).get("ui_permissions", {})

    async def get_ui_scopes_bulk(self, names):
        out = {}
        for name in names:
            ui = self.docs.get(name, {}).get("ui_permissions", {})
            if ui:
                out[name] = ui
        return out


def build_two_cells(wire_root: Path):
    """Provision A/B cells and capture the real authorization payloads they send to registry."""
    sys.path.insert(0, str(wire_root / "cell-manager"))
    from cell_manager import (
        CellGrant,
        CellManager,
        CellManagerConfig,
        FakeDriver,
        FakeRegistryClient,
    )
    from cell_manager.registry.http import HttpRegistryClient

    tmp = Path(tempfile.mkdtemp(prefix="wire-tenant-isolation-probe-"))
    cfg = CellManagerConfig.from_env(env={
        "CELL_MANAGER_HOME": str(tmp / "cell-home"),
        "CELL_IMAGE": "fd-wire/cell-daas:test",
        "CELL_GATEWAY_URL": "https://mcp.finddatatech.cloud/mcp",
        "CELL_REGISTRY_URL": "https://registry.example.test",
        "CELL_DRIVER": "fake",
        "CELL_REGISTRY_MODE": "fake",
        "CELL_PREFLIGHT_MAP_PATH": "/api/sub2api-caller-map",
        "CELL_CUSTOMER_IDENTITY_MAP": json.dumps({
            "acme": {"username": "acme-user", "sub2api_user_id": "701"},
            "globex": {"username": "globex-user", "sub2api_user_id": "702"},
        }),
    })
    manager = CellManager(
        driver=FakeDriver(),
        registry=FakeRegistryClient(),
        config=cfg,
        clock=lambda: datetime(2026, 12, 28, 0, 0, tzinfo=timezone.utc),
    )
    states = {}
    for cid in ("acme", "globex"):
        status = manager.provision(cid)
        states[cid] = status.to_dict() if hasattr(status, "to_dict") else dict(status.__dict__)

    assert states["acme"]["state"] == "active", states["acme"]
    assert states["globex"]["state"] == "active", states["globex"]
    assert states["acme"]["container_name"] != states["globex"]["container_name"]
    assert states["acme"]["volume_path"] != states["globex"]["volume_path"]

    captured: list[dict] = []

    class CaptureHttpRegistryClient(HttpRegistryClient):
        def _request(
            self,
            method,
            path,
            *,
            data=None,
            ok,
            content_type="application/json",
            read_json=False,
        ):
            self.captured.append(
                {"method": method, "path": path, "data": data, "content_type": content_type}
            )
            if path == "/api/servers/groups/import":
                return 201
            if path == "/api/servers/register":
                return 201
            return 200

        def __init__(self):
            super().__init__(
                "https://registry.example.test",
                caller_map_path="/api/sub2api-caller-map",
            )
            self.captured = captured

    grant_face = CellGrant(registry=CaptureHttpRegistryClient(), config=cfg)
    grant_details = {cid: grant_face.grant(cid) for cid in ("acme", "globex")}

    scope_docs: dict[str, dict] = {}
    register_forms: dict[str, dict[str, str]] = {}
    for item in captured:
        if item["path"] == "/api/servers/groups/import":
            payload = item["data"]
            assert isinstance(payload, dict), "scope import payload should be JSON dict"
            scope_docs[payload["scope_name"]] = {
                "_id": payload["scope_name"],
                "server_access": payload["server_access"],
                "group_mappings": payload["group_mappings"],
                "ui_permissions": payload["ui_permissions"],
            }
            assert payload.get("create_in_idp") is False, payload
        elif item["path"] == "/api/servers/register":
            fields = {
                k: v[0]
                for k, v in parse_qs(item["data"].decode("utf-8")).items()
            }
            register_forms[fields["path"].lstrip("/")] = fields

    # Assert the authorization bundle is genuinely per-customer: A's scope only
    # names A's cell, B's scope only names B's cell; visibility is restricted to
    # the owning synthetic group (no cross-tenant entry can exist).
    for cid, other in (("acme", "globex"), ("globex", "acme")):
        scope_name = cfg.scope_name(cid)
        doc = scope_docs[scope_name]
        assert doc["server_access"] == [
            {"server": f"fd-wire-cell-{cid}", "methods": ["all"], "tools": ["all"]}
        ], doc
        assert doc["group_mappings"] == [cfg.cell_group(cid)], doc
        assert doc["ui_permissions"] == {"list_service": [f"fd-wire-cell-{cid}"]}, doc
        assert f"fd-wire-cell-{other}" not in json.dumps(doc), doc
        form = register_forms[f"fd-wire-cell-{cid}"]
        assert form["visibility"] == "group-restricted", form
        assert form["allowed_groups"] == cfg.cell_group(cid), form
        assert f"fd-wire-cell-{other}" not in json.dumps(form), form
        assert grant_details[cid]["scope"] == scope_name, grant_details[cid]

    return {
        "cfg": cfg,
        "tmp": tmp,
        "states": states,
        "scope_docs": scope_docs,
        "register_forms": register_forms,
    }


async def run_a1(cfg, scope_docs, register_forms):
    registry_root = Path(os.environ["FD_REGISTRY_ROOT"])
    sys.path.insert(0, str(registry_root))
    sys.path.insert(0, str(registry_root / "auth_server"))
    os.chdir(registry_root)

    import registry.repositories.factory as factory
    from registry.auth import dependencies

    docs = dict(scope_docs)
    docs["mcp-business-wire-execute"] = SHARED_SCOPE_DOC
    repo = FakeScopeRepo(docs)
    factory.get_scope_repository = lambda: repo

    groups_a = cfg.customer_key_groups("acme")
    scopes_a = await dependencies.map_cognito_groups_to_scopes(groups_a)
    ctx = await dependencies._derive_user_context(
        username="acme-user",
        groups=groups_a,
        scopes=scopes_a,
        auth_method="jwt",
        provider="test-provider",
    )

    expected = {"fd-find-data-business-mcp", "fd-wire-cell-acme"}
    assert set(ctx["accessible_servers"]) == expected, ctx["accessible_servers"]
    assert "fd-wire-cell-globex" not in ctx["accessible_servers"], ctx["accessible_servers"]
    assert set(ctx["accessible_services"]) == expected, ctx["accessible_services"]
    assert "fd-wire-cell-globex" not in ctx["accessible_services"], ctx["accessible_services"]

    # Server documents mirror the registry registration shape: shared business
    # surface + each customer's cell (name=display_name from register form).
    servers = {
        "/fd-find-data-business-mcp": {
            "path": "/fd-find-data-business-mcp",
            "server_name": "fd-find-data-business-mcp",
            "description": "共享业务面",
            "proxy_pass_url": "http://fd-find-data-business-mcp:8000",
            "tags": [],
            "num_tools": 1,
            "license": "MIT",
            "visibility": "public",
            "is_enabled": True,
            "version": "v1.0.0",
            "is_active": True,
        },
        "/fd-wire-cell-acme": {
            "path": "/fd-wire-cell-acme",
            "server_name": register_forms["fd-wire-cell-acme"]["name"],
            "description": "acme cell",
            "proxy_pass_url": "http://fd-wire-cell-acme:8000",
            "tags": [],
            "num_tools": 2,
            "license": "MIT",
            "visibility": "group-restricted",
            "allowed_groups": ["wire-cust-acme"],
            "is_enabled": True,
            "version": "v1.0.0",
            "is_active": True,
        },
        "/fd-wire-cell-globex": {
            "path": "/fd-wire-cell-globex",
            "server_name": register_forms["fd-wire-cell-globex"]["name"],
            "description": f"globex cell {B_SECRET_MARKER}",
            "proxy_pass_url": "http://fd-wire-cell-globex:8000",
            "tags": [],
            "num_tools": 2,
            "license": "MIT",
            "visibility": "group-restricted",
            "allowed_groups": ["wire-cust-globex"],
            "is_enabled": True,
            "version": "v1.0.0",
            "is_active": True,
        },
    }

    class FakeServerRepo:
        async def list_by_ids(self, paths):
            return {p: dict(servers[p]) for p in paths if p in servers}

        async def get_all(self):
            return {p: dict(v) for p, v in servers.items()}

    import registry.main as registry_main
    import registry.api.server_routes as routes
    from registry.auth.dependencies import nginx_proxied_auth
    from fastapi.testclient import TestClient

    routes.server_service._repo = FakeServerRepo()
    routes.security_scanner_service = SimpleNamespace(
        get_scan_summaries=AsyncMock(return_value={})
    )
    app = registry_main.app
    app.dependency_overrides[nginx_proxied_auth] = lambda: ctx
    try:
        with patch(
            "registry.repositories.factory.get_search_repository",
            return_value=SimpleNamespace(),
        ):
            client = TestClient(app)
            resp = client.get("/api/servers?limit=100&include_tools=false")
    finally:
        app.dependency_overrides.pop(nginx_proxied_auth, None)

    assert resp.status_code == 200, (resp.status_code, resp.text[:400])
    payload = resp.json()
    listed_paths = sorted(s["path"] for s in payload.get("servers", []))
    assert listed_paths == ["/fd-find-data-business-mcp", "/fd-wire-cell-acme"], listed_paths
    text = resp.text
    assert "globex" not in text.lower(), text[:400]
    assert B_SECRET_MARKER.lower() not in text.lower(), text[:400]
    return {
        "scenario": "A1",
        "ok": True,
        "detail": "A 的 key 列目录只看到共享业务面 + 自己 cell；B 的 cell 不在结果里",
        "listed": listed_paths,
        "accessible_servers": sorted(ctx["accessible_servers"]),
        "accessible_services": sorted(ctx["accessible_services"]),
        "scope_docs": sorted(docs),
    }


async def run_a2(cfg, scope_docs):
    registry_root = Path(os.environ["FD_REGISTRY_ROOT"])
    sys.path.insert(0, str(registry_root))
    sys.path.insert(0, str(registry_root / "auth_server"))
    os.chdir(registry_root)

    import auth_server.server as auth_server
    from fastapi.testclient import TestClient
    from registry.schemas.patch_key import PATCH_KEY_STATUS_ACTIVE, PatchKeyInfo

    docs = dict(scope_docs)
    docs["mcp-business-wire-execute"] = SHARED_SCOPE_DOC
    repo = FakeScopeRepo(docs)
    auth_server.get_scope_repository = lambda: repo
    auth_server._get_blocked_tools = AsyncMock(return_value=set())

    key_a = "wgk-" + "a" * 40
    key_b = "wgk-" + "b" * 40
    infos = {
        key_a: PatchKeyInfo(
            key_id="key-acme-001",
            name="acme-customer-track",
            key_prefix=key_a[:12],
            username="acme-user",
            email="acme@example.test",
            provider="customer-idp",
            groups=cfg.customer_key_groups("acme"),
            status=PATCH_KEY_STATUS_ACTIVE,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        ),
        key_b: PatchKeyInfo(
            key_id="key-globex-001",
            name="globex-customer-track",
            key_prefix=key_b[:12],
            username="globex-user",
            email="globex@example.test",
            provider="customer-idp",
            groups=cfg.customer_key_groups("globex"),
            status=PATCH_KEY_STATUS_ACTIVE,
            created_at=datetime(2026, 1, 1, tzinfo=timezone.utc),
        ),
    }

    class FakePatchKeyService:
        async def verify_key(self, key):
            return infos.get(key)

        async def touch_last_used(self, key_id):
            return None

    with patch(
        "registry.services.patch_key_service.get_patch_key_service",
        new=AsyncMock(return_value=FakePatchKeyService()),
    ):
        client = TestClient(auth_server.app)

        def call(key: str, path: str):
            return client.get(
                "/validate",
                headers={
                    "Authorization": f"Bearer {key}",
                    "X-Original-URL": f"https://mcp.finddatatech.cloud{path}",
                },
            )

        # A's key -> B's cell: denied with 403, no B data payload.
        denied = call(key_a, "/fd-wire-cell-globex/mcp")
        # A's key -> own cell + shared business surface: allowed.
        own = call(key_a, "/fd-wire-cell-acme/mcp")
        shared = call(key_a, "/fd-find-data-business-mcp/mcp")
        # Symmetry: B's key -> A's cell denied; B's own cell allowed.
        denied_rev = call(key_b, "/fd-wire-cell-acme/mcp")
        own_b = call(key_b, "/fd-wire-cell-globex/mcp")

    assert denied.status_code == 403, (denied.status_code, denied.text[:300])
    denied_body = denied.json()
    assert "valid" not in denied_body, denied_body
    assert B_SECRET_MARKER.lower() not in denied.text.lower(), denied.text
    assert own.status_code == 200 and own.json().get("valid") is True, (own.status_code, own.text[:300])
    assert shared.status_code == 200 and shared.json().get("valid") is True, (
        shared.status_code,
        shared.text[:300],
    )
    assert denied_rev.status_code == 403, (denied_rev.status_code, denied_rev.text[:300])
    assert own_b.status_code == 200 and own_b.json().get("valid") is True, (
        own_b.status_code,
        own_b.text[:300],
    )
    return {
        "scenario": "A2",
        "ok": True,
        "detail": "A 的 key 调 B 的 cell 被 403 拒（不返回 B 数据）；调自己 cell 与共享业务面 200",
        "statuses": {
            "a_to_b": denied.status_code,
            "a_to_own": own.status_code,
            "a_to_shared": shared.status_code,
            "b_to_a": denied_rev.status_code,
            "b_to_own": own_b.status_code,
        },
        "denied_body": denied_body,
    }


def main() -> int:
    if len(sys.argv) < 4:
        print(
            "usage: wire-tenant-isolation-probe.py <fd-wire-root> <fd-mcp-registry-root> <A1|A2>",
            file=sys.stderr,
        )
        return 2
    wire_root = Path(sys.argv[1]).resolve()
    registry_root = Path(sys.argv[2]).resolve()
    scenario = sys.argv[3]
    if scenario not in ("A1", "A2"):
        print(json.dumps({"ok": False, "error": f"unknown scenario {scenario}"}))
        return 2
    os.environ["FD_REGISTRY_ROOT"] = str(registry_root)
    built = None
    sink = io.StringIO()
    try:
        with redirect_stdout(sink):
            built = build_two_cells(wire_root)
            if scenario == "A1":
                out = asyncio.run(
                    run_a1(built["cfg"], built["scope_docs"], built["register_forms"])
                )
            else:
                out = asyncio.run(run_a2(built["cfg"], built["scope_docs"]))
        print(json.dumps(out, ensure_ascii=False))
        return 0
    except Exception as exc:  # noqa: BLE001 — surface any failure as red
        print(
            json.dumps(
                {"ok": False, "scenario": scenario, "error": f"{type(exc).__name__}: {exc}"},
                ensure_ascii=False,
            )
        )
        return 1
    finally:
        if built and built.get("tmp"):
            shutil.rmtree(str(built["tmp"]), ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())