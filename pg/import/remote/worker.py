#!/usr/bin/env python3
# Remote read-only worker for Platform -> PG import.
#   stats <db> [db ...]          JSON per db: per-table nrows / bytes / max(id) / max(ts)
#   dump <db> <table>             PostgreSQL COPY text stream on stdout (mode=ro, query_only)
# Never opens rw, never writes the source db.
import sqlite3, json, os, sys, time, datetime

def iso(ts):
    if ts is None: return None
    try: return datetime.datetime.utcfromtimestamp(ts).strftime('%Y-%m-%d %H:%M:%SZ')
    except Exception: return None

def connect_ro(path):
    con = sqlite3.connect(f'file:{path}?mode=ro', uri=True, timeout=15)
    con.execute('PRAGMA query_only=ON')
    return con

def regular_tables(cur):
    cur.execute("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name")
    out = []
    for name, sql in cur.fetchall():
        if name.startswith('sqlite_'): continue
        out.append((name, sql or ''))
    return out

def stats_db(path):
    rec = {'path': path, 'size': os.path.getsize(path), 'mtime': iso(os.path.getmtime(path)),
           'tables': [], 'error': None}
    try:
        con = connect_ro(path); cur = con.cursor()
        bytes_by = {}
        try:
            for name, b in cur.execute("SELECT name, SUM(pgsize) FROM dbstat GROUP BY name"):
                bytes_by[name] = b
        except Exception as e:
            rec['dbstat_error'] = str(e)
        for name, sql in regular_tables(cur):
            cur.execute(f'PRAGMA table_info("{name}")')
            colinfo = [(r[1], r[2] or '') for r in cur.fetchall()]
            cols = [c[0] for c in colinfo]
            # probe stored value types per column (SQLite flexible typing: a declared
            # INTEGER column can hold TEXT). Record the typeof set for PG type mapping.
            col_types = {}
            for cname in cols:
                try:
                    cur.execute(f'SELECT DISTINCT typeof("{cname}") FROM "{name}"')
                    col_types[cname] = sorted({r[0] for r in cur.fetchall()})
                except Exception:
                    col_types[cname] = []
            nrows = None; max_id = None; max_ts = None
            try:
                cur.execute(f'SELECT COUNT(*) FROM "{name}"')
                nrows = cur.fetchone()[0]
                if nrows:
                    if 'id' in cols:
                        try:
                            cur.execute(f'SELECT MAX("id") FROM "{name}"'); max_id = cur.fetchone()[0]
                        except Exception: pass
                    for cand in ('created_at','createdAt','ts','updated_at','at'):
                        if cand in cols:
                            try:
                                cur.execute(f'SELECT MAX("{cand}") FROM "{name}"'); max_ts = cur.fetchone()[0]; break
                            except Exception: pass
            except Exception as e:
                rec.setdefault('table_errors', {})[name] = str(e)
            rec['tables'].append({'name': name, 'sql': sql, 'columns': cols,
                                   'col_types': col_types, 'col_decl': dict(colinfo),
                                   'nrows': nrows, 'bytes': bytes_by.get(name),
                                   'max_id': max_id, 'max_ts': max_ts})
        con.close()
    except Exception as e:
        rec['error'] = f'{type(e).__name__}: {e}'
    return rec

def copy_esc(v):
    if v is None: return r'\N'
    if isinstance(v, bytes): return r'\x' + v.hex()
    if isinstance(v, float):
        if v != v: return 'NaN'
        if v == float('inf'): return 'Infinity'
        if v == float('-inf'): return '-Infinity'
        return repr(v)
    s = str(v)
    s = s.replace('\\', '\\\\').replace('\t', '\\t').replace('\n', '\\n').replace('\r', '\\r')
    return s

def dump_db_table(path, table, where=None):
    con = connect_ro(path); cur = con.cursor()
    cur.execute(f'PRAGMA table_info("{table}")')
    cols = [r[1] for r in cur.fetchall()]
    q = 'SELECT "' + '","'.join(cols) + f'" FROM "{table}"'
    if where:
        q += f' WHERE {where}'
    cur.execute(q)
    out = sys.stdout
    buf = []
    for row in cur:
        buf.append('\t'.join(copy_esc(v) for v in row))
        if len(buf) >= 500:
            out.write('\n'.join(buf) + '\n'); buf = []
    if buf: out.write('\n'.join(buf) + '\n')
    con.close()

def range_col(path, table, col):
    con = connect_ro(path); cur = con.cursor()
    cur.execute(f'SELECT MIN("{col}"), MAX("{col}"), COUNT(*) FROM "{table}"')
    lo, hi, n = cur.fetchone()
    con.close()
    return {'min': lo, 'max': hi, 'rows': n}

if __name__ == '__main__':
    cmd = sys.argv[1]
    if cmd == 'stats':
        for p in sys.argv[2:]:
            print(json.dumps(stats_db(p), ensure_ascii=False)); sys.stdout.flush()
    elif cmd == 'dump':
        dump_db_table(sys.argv[2], sys.argv[3], sys.argv[4] if len(sys.argv) > 4 else None)
    elif cmd == 'range':
        print(json.dumps(range_col(sys.argv[2], sys.argv[3], sys.argv[4]), ensure_ascii=False))
    else:
        sys.exit(f'unknown cmd {cmd}')
