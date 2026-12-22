#!/usr/bin/env python3
"""Inventory Platform SQLite dbs on cheap-7: upload read-only inspector, run it, collect JSON."""
import os, sys, json, time, subprocess
sys.path.insert(0, os.path.dirname(__file__))
import ssh_helper, targets

HERE = os.path.dirname(__file__)
DATA = os.path.join(HERE, 'reports-data')
os.makedirs(DATA, exist_ok=True)

def main():
    listing = open('/tmp/platform_db_list.txt').read()
    rows = targets.parse_listing(listing)
    inc = [r for r in rows if r['decision'] == 'import']
    print(f"import candidates: {len(inc)}; excluded: {len(rows)-len(inc)}")

    # stage remote inspector + paths file
    ssh_helper.ssh('cheap-7', 'mkdir -p /tmp/pgimport')
    ssh_helper.scp_to('cheap-7', os.path.join(HERE, 'remote', 'inventory.py'), '/tmp/pgimport/inventory.py')
    paths_file = os.path.join(DATA, 'paths.txt')
    with open(paths_file, 'w') as f:
        for r in inc:
            f.write(r['path'] + '\n')
    ssh_helper.scp_to('cheap-7', paths_file, '/tmp/pgimport/paths.txt')

    t0 = time.time()
    secret = [x for x in json.load(open(os.path.expanduser('~/finddata/secrets/ssh-config.json')))
              if x['name'] == 'china-cheap-7'][0]['password']
    remote = 'PATHS_FILE=/tmp/pgimport/paths.txt BIG_LIMIT_MB=200 python3 /tmp/pgimport/inventory.py'
    cmd = ['sshpass', '-p', secret,
           'ssh', '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR',
           'root@100.64.0.14', '-p', '22', remote]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    print('ssh rc', r.returncode, 'elapsed %.1fs' % (time.time() - t0))
    if r.stderr.strip():
        print('STDERR:', r.stderr[-1000:])

    by_path = {r['path']: r for r in rows}
    records = []
    for line in r.stdout.splitlines():
        if not line.strip():
            continue
        rec = json.loads(line)
        rec.update(by_path.get(rec['path'], {}))
        records.append(rec)

    # preserve excluded rows too for the report
    for r in rows:
        if r['decision'] == 'exclude' and not any(x['path'] == r['path'] for x in records):
            records.append(r)

    json.dump(records, open(os.path.join(DATA, 'inventory.json'), 'w'), ensure_ascii=False, indent=1)

    # summary
    tot = 0
    for rec in records:
        if rec['decision'] != 'import':
            continue
        n = sum((t.get('nrows') or 0) for t in rec.get('tables', []) if 'nrows' in t)
        tot += rec['size']
        tbl = ', '.join(f"{t['name']}({t.get('nrows','?')})" for t in rec.get('tables', []))
        print(f"{rec['schema']:28} {rec['size']/1e6:8.1f}MB rows~{n:<8} {rec['rel']}")
        for t in rec.get('tables', []):
            if 'error' in t:
                print('    ERR', t['name'], t['error'])
    print(f"\nsource size (import candidates): {tot/1e6:.1f} MB")

if __name__ == '__main__':
    main()
