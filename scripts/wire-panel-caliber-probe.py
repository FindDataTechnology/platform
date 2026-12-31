#!/usr/bin/env python3
"""Real-execution probe for fd-wire per-panel as_of semantics.

us-wp-panel-caliber-visible A1/A2 (change wire-platform-panel-caliber-evidence).
Loads fd-wire's real ``refresh_spec_with_contracts`` against an in-memory sqlite
datasets DB and asserts the per-panel fetch-time contract:

  A1  kept panel keeps its real old as_of; kept snapshot without as_of stays
      empty (unknown) instead of borrowing the whole-board refresh time.
  A2  a normally refreshed panel gets the current refresh moment each time and
      never retains the previous round's as_of.

Prints one JSON line on stdout; exits 0 only when every assertion holds.
"""

from __future__ import annotations

import json
import sys


def main() -> int:
    if len(sys.argv) < 3:
        print("usage: wire-panel-caliber-probe.py <fd-wire-root> <A1|A2>", file=sys.stderr)
        return 2
    repo, scenario = sys.argv[1], sys.argv[2]
    sys.path.insert(0, f"{repo}/api")

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker
    from sqlalchemy.pool import StaticPool

    from fd_wire_api.artifacts import query_contract
    from fd_wire_api.datasets.db import DatasetsBase
    from fd_wire_api.datasets.models import Dataset, DatasetColumn, DatasetRow

    class FakeEngine:
        """Deterministic engine stub: returns the dataset's single amount row."""

        def call(self, tool, args):  # noqa: ARG002
            return {"columns": ["amount"], "rows": [[1]]}

    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    DatasetsBase.metadata.create_all(bind=engine)
    db = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)()
    try:
        dataset = Dataset(
            id="ds-1",
            customer_id="cust-001",
            key="sales",
            name="sales",
            source_kind="upload",
            storage_tier="api",
            columns_json=[{"name": "amount", "type": "REAL"}],
        )
        db.add(dataset)
        db.flush()
        db.add(DatasetColumn(dataset_id=dataset.id, name="amount", dtype="REAL", ordinal=0))
        db.add(DatasetRow(dataset_id=dataset.id, row_index=0, data={"amount": 1}))
        db.commit()

        def panel(pid: str, *, query: dict | None = None, snapshot: dict | None = None) -> dict:
            entry = {
                "id": pid,
                "type": "table",
                "title": pid,
                "span": 1,
                "snapshot": snapshot or {"columns": ["amount"], "rows": [[0]]},
            }
            if query is not None:
                entry["query"] = query
            return entry

        def refresh(spec: dict, now: str):
            return query_contract.refresh_spec_with_contracts(
                db,
                spec=spec,
                customer_id="cust-001",
                engine_factory=lambda customer_id: FakeEngine(),
                now=now,
            )

        if scenario == "A1":
            old = "2026-12-01T08:00:00Z"
            now = "2026-12-05T10:00:00Z"
            spec = {
                "title": "看板",
                "spec": {
                    "panels": [
                        panel(
                            "p1",
                            query={"dataset_id": "ds-1", "columns": ["amount"]},
                            snapshot={"columns": ["amount"], "rows": [[0]], "as_of": old},
                        ),
                        panel(
                            "p2",
                            snapshot={"columns": ["amount"], "rows": [[2]], "as_of": old},
                        ),
                        panel(
                            "p3",
                            snapshot={"columns": ["amount"], "rows": [[3]]},
                        ),
                    ]
                },
            }
            new_spec, results = refresh(spec, now)
            panels = new_spec["spec"]["panels"]
            by_id = {item["panel_id"]: item for item in results}

            if panels[0]["snapshot"].get("as_of") != now:
                raise AssertionError(
                    f"refreshed panel p1 should stamp current now={now}, got {panels[0]['snapshot'].get('as_of')!r}"
                )
            if by_id["p1"] != {"panel_id": "p1", "status": "refreshed", "as_of": now}:
                raise AssertionError(f"unexpected refreshed result for p1: {by_id['p1']!r}")

            if panels[1]["snapshot"].get("as_of") != old:
                raise AssertionError(
                    f"kept panel p2 must keep real fetch time {old}, got {panels[1]['snapshot'].get('as_of')!r}"
                )
            if by_id["p2"] != {"panel_id": "p2", "status": "kept", "as_of": old}:
                raise AssertionError(f"unexpected kept result for p2: {by_id['p2']!r}")

            if "as_of" in panels[2]["snapshot"]:
                raise AssertionError(
                    f"kept panel p3 without prior as_of must not invent time, got {panels[2]['snapshot'].get('as_of')!r}"
                )
            if by_id["p3"] != {"panel_id": "p3", "status": "kept"}:
                raise AssertionError(f"unexpected unknown-time kept result for p3: {by_id['p3']!r}")

            out = {
                "scenario": "A1",
                "ok": True,
                "detail": "kept 保留真实旧 as_of / 无 as_of 快照不编造时间 / refreshed 拿本轮 as_of",
                "kept_as_of": panels[1]["snapshot"]["as_of"],
                "unknown_kept_result": by_id["p3"],
            }
        elif scenario == "A2":
            old = "2026-12-01T08:00:00Z"
            t1 = "2026-12-05T10:00:00Z"
            t2 = "2026-12-05T11:00:00Z"
            spec = {
                "title": "看板",
                "spec": {
                    "panels": [
                        panel(
                            "p1",
                            query={"dataset_id": "ds-1", "columns": ["amount"]},
                            snapshot={"columns": ["amount"], "rows": [[0]], "as_of": old},
                        )
                    ]
                },
            }
            spec1, res1 = refresh(spec, t1)
            snap1 = spec1["spec"]["panels"][0]["snapshot"]
            if snap1.get("as_of") != t1 or snap1.get("as_of") == old:
                raise AssertionError(
                    f"first refresh must replace old as_of with {t1}, got {snap1.get('as_of')!r}"
                )
            if res1 != [{"panel_id": "p1", "status": "refreshed", "as_of": t1}]:
                raise AssertionError(f"unexpected first refresh result: {res1!r}")

            spec2, res2 = refresh(spec1, t2)
            snap2 = spec2["spec"]["panels"][0]["snapshot"]
            if snap2.get("as_of") != t2 or snap2.get("as_of") == t1:
                raise AssertionError(
                    f"second refresh must replace previous as_of with {t2}, got {snap2.get('as_of')!r}"
                )
            if res2 != [{"panel_id": "p1", "status": "refreshed", "as_of": t2}]:
                raise AssertionError(f"unexpected second refresh result: {res2!r}")
            payload = json.dumps({"snapshot": snap2, "result": res2})
            if old in payload or t1 in payload:
                raise AssertionError(f"previous-round timestamp leaked into latest refresh: {payload}")

            out = {
                "scenario": "A2",
                "ok": True,
                "detail": "两次正常刷新的快照与结果 as_of 依次前进，不残留上一轮时刻",
                "as_of_progression": [old, snap1["as_of"], snap2["as_of"]],
            }
        else:
            print(json.dumps({"ok": False, "error": f"unknown scenario {scenario}"}, ensure_ascii=False))
            return 2

        print(json.dumps(out, ensure_ascii=False))
        return 0
    except AssertionError as exc:
        print(json.dumps({"ok": False, "scenario": scenario, "error": str(exc)}, ensure_ascii=False))
        return 1
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())