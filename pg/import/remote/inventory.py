#!/usr/bin/env python3
# Remote (cheap-7) read-only inventory for Platform SQLite files.
# Usage: python3 inventory.py <path1> [path2 ...]
# Emits one JSON object per db on stdout (JSON Lines). Never opens rw, never writes source.
import sqlite3, json, os, sys, time, datetime

def iso(ts):
    if ts is None:
        return None
    try:
        return datetime.datetime.utcfromtimestamp(ts).strftime('%Y-%m-%d %H:%M:%SZ')
    except Exception:
        return None

def summarize_table(cur, name, sql, big=False):
    cur.execute(f'PRAGMA table_info("{name}")')
    cols = [{'cid': r[0], 'name': r[1], 'type': (r[2] or '').upper(),
             'notnull': int(r[3]), 'pk': int(r[5])} for r in cur.fetchall()]
    colnames = [c['name'] for c in cols]
    nrows = None if big else 0
    max_id = None
    max_created = None
    if not big:
      try:
        cur.execute(f'SELECT COUNT(*) FROM "{name}"')
        nrows = cur.fetchone()[0]
      except Exception as e:
        return {'name': name, 'error': f'count: {e}'}
    if nrows and nrows > 0:
        if 'id' in colnames:
            try:
                cur.execute(f'SELECT MAX("id") FROM "{name}"')
                max_id = cur.fetchone()[0]
            except Exception:
                pass
        for cand in ('created_at', 'createdAt', 'ts', 'timestamp', 'updated_at'):
            if cand in colnames:
                try:
                    cur.execute(f'SELECT MAX("{cand}") FROM "{name}"')
                    max_created = cur.fetchone()[0]
                    break
                except Exception:
                    pass
    return {'name': name, 'columns': cols, 'nrows': nrows,
            'max_id': max_id, 'max_created_at': max_created, 'sql': sql}

BIG_LIMIT_MB = float(os.environ.get('BIG_LIMIT_MB', '200'))

def main():
    paths = sys.argv[1:]
    if os.environ.get('PATHS_FILE'):
        paths = [l.strip() for l in open(os.environ['PATHS_FILE']) if l.strip()]
    for path in paths:
        rec = {'path': path, 'size': os.path.getsize(path) if os.path.exists(path) else None,
               'mtime': iso(os.path.getmtime(path)) if os.path.exists(path) else None,
               'tables': [], 'views': [], 'error': None}
        if rec['size'] == 0:
            rec['error'] = 'empty file (0 bytes)'
            print(json.dumps(rec, ensure_ascii=False)); sys.stdout.flush(); continue
        rec['big'] = bool(rec['size'] and rec['size'] > BIG_LIMIT_MB * 1024 * 1024)
        uri = f'file:{path}?mode=ro'
        try:
            con = sqlite3.connect(uri, uri=True, timeout=10)
            con.execute('PRAGMA query_only=ON')
            cur = con.cursor()
            cur.execute("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table','view') ORDER BY type, name")
            for typ, name, sql in cur.fetchall():
                if name.startswith('sqlite_'):
                    continue
                if typ == 'view':
                    rec['views'].append(name)
                else:
                    try:
                        rec['tables'].append(summarize_table(cur, name, sql, big=rec['big']))
                    except Exception as e:
                        rec['tables'].append({'name': name, 'error': str(e)})
            con.close()
        except Exception as e:
            rec['error'] = f'{type(e).__name__}: {e}'
        print(json.dumps(rec, ensure_ascii=False)); sys.stdout.flush()

if __name__ == '__main__':
    main()
