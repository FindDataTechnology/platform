#!/usr/bin/env python3
"""Classify Platform SQLite files on cheap-7 and map to shared-PG (role=platform, db=platform).

Schema convention (aligned with README §2 and platform-core flow):
  global app.db            -> schema main
  global fleets.db         -> schema fleets
  global other dbs         -> schema main
  cell <id> app.db         -> schema cell_<id>
  cell <id> trace.db       -> schema cell_<id>_trace
  cell <id> fleets.db      -> schema cell_<id>_fleets
  cell <id> clusters/packs/blueprints/task-flows/knowledge/work -> cell_<id>_<kind>
All tables in a SQLite file land in one schema; original table names are preserved.
"""
import os, re

BASE = '/opt/platform'

EXCLUDE_PATTERNS = [
    ('facet-flow', r'/facet(/|$)'),
    ('facet-backup', r'/facet-backup/'),
    ('facet-site', r'/facet-site/'),
    ('backup-dir', r'/keys-backup-[^/]+/'),
    ('workspace-snapshot', r'/workspace/'),
    ('nested-data-dup', r'/data/data/data/'),
]
EXCLUDE_OTHER_COMPONENT = {
    'wanxing.db': 'wanxing 组件独立 role/db，不纳入 platform',
    'fd_quant_ledger.db': 'fd-quant 组件独立库，不纳入 platform',
    'fd.db': '空文件/其他组件',
}

# cell relative path suffix -> (schema suffix, kind label)
CELL_MAP = [
    (r'^data/data/app\.db$', ''),
    (r'^data/trace\.db$', '_trace'),
    (r'^data/data/fleets\.db$', '_fleets'),
    (r'^data/data/clusters\.db$', '_clusters'),
    (r'^data/data/packs\.db$', '_packs'),
    (r'^data/data/blueprints\.db$', '_blueprints'),
    (r'^data/data/task-flows\.db$', '_taskflows'),
    (r'^data/knowledge\.db$', '_knowledge'),
    (r'^data/facet-work/work/work\.sqlite$', '_work'),
]

def _exclude_reason(rel):
    for label, pat in EXCLUDE_PATTERNS:
        if re.search(pat, '/' + rel):
            return label
    return None

def classify(path, size, mtime):
    rel = os.path.relpath(path, BASE)
    fname = os.path.basename(path)
    rec = {'path': path, 'rel': rel, 'size': size, 'mtime': mtime,
           'role': 'platform', 'database': 'platform', 'schema': None,
           'decision': 'import', 'reason': '', 'cell': None}

    if size == 0:
        rec['decision'] = 'exclude'; rec['reason'] = '0 字节空文件'; return rec

    why = _exclude_reason(rel)
    if why:
        rec['decision'] = 'exclude'; rec['reason'] = why; return rec
    if fname in EXCLUDE_OTHER_COMPONENT:
        rec['decision'] = 'exclude'; rec['reason'] = EXCLUDE_OTHER_COMPONENT[fname]; return rec

    m = re.match(r'^cells/([0-9a-f]{16})/', rel)
    if m:
        cell = m.group(1)
        rec['cell'] = cell
        sub = rel[len(f'cells/{cell}/'):]
        for pat, suffix in CELL_MAP:
            if re.match(pat, sub):
                rec['schema'] = f'cell_{cell}{suffix}'
                return rec
        # unknown cell-local db -> keep under cell schema with db basename
        kind = re.sub(r'[^a-z0-9]+', '_', os.path.splitext(fname)[0]).strip('_')
        rec['schema'] = f'cell_{cell}_{kind}'
        return rec

    # global
    if rel == 'data/app.db':
        rec['schema'] = 'main'
    elif rel == 'data/fleets.db':
        rec['schema'] = 'fleets'
    elif rel == 'data/packs.db':
        # packs 表与 cells/packs.db 同名，隔离到独立 schema 避免主键冲突
        rec['schema'] = 'main_packs'
    elif rel == 'cells/packs.db':
        rec['schema'] = 'main_cells_packs'
    elif rel in ('data/clusters.db', 'data/blueprints.db',
                 'cells/cells-registry.db', 'cells/broadcasts.db',
                 'cells/share-tokens.db', 'cells/zhiyu.db'):
        rec['schema'] = 'main'
    else:
        rec['decision'] = 'exclude'; rec['reason'] = '未识别的全局库，待人工确认'
    return rec

def parse_listing(text):
    out = []
    for line in text.splitlines():
        if not line.strip():
            continue
        path, size, mtime = line.split('\t')
        out.append(classify(path, int(size), mtime))
    return out

if __name__ == '__main__':
    import sys, json
    rows = parse_listing(open(sys.argv[1]).read())
    for r in rows:
        print(f"{r['decision']:7} {r['schema'] or '-':28} {r['size']:>10} {r['rel']}")
    imp = [r for r in rows if r['decision'] == 'import']
    print(f"\nimport={len(imp)} exclude={len(rows)-len(imp)}")
