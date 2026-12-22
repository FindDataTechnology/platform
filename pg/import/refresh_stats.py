#!/usr/bin/env python3
"""Re-run read-only stats (incl. per-column typeof probe) on import dbs remotely, merge into inventory.json."""
import os, sys, json, subprocess, time
sys.path.insert(0, os.path.dirname(__file__))
import ssh_helper

HERE = os.path.dirname(__file__)
DATA = os.path.join(HERE, 'reports-data')

def main():
    inv = json.load(open(os.path.join(DATA, 'inventory.json')))
    paths = [r['path'] for r in inv if r.get('decision') == 'import']
    print(f'stats on {len(paths)} dbs')
    ssh_helper.ssh('cheap-7', 'mkdir -p /tmp/pgimport')
    ssh_helper.scp_to('cheap-7', os.path.join(HERE, 'remote', 'worker.py'), '/tmp/pgimport/worker.py')

    secret = [x for x in json.load(open(os.path.expanduser('~/finddata/secrets/ssh-config.json')))
              if x['name'] == 'china-cheap-7'][0]['password']
    remote = 'python3 /tmp/pgimport/worker.py stats ' + ' '.join(f"'{p}'" for p in paths)
    t0 = time.time()
    r = subprocess.run(['sshpass', '-p', secret, 'ssh', '-o', 'StrictHostKeyChecking=no',
                        '-o', 'LogLevel=ERROR', 'root@100.64.0.14', '-p', '22', remote],
                       capture_output=True, text=True, timeout=3600)
    print('ssh rc', r.returncode, 'elapsed %.1fs' % (time.time() - t0))
    if r.stderr.strip(): print('STDERR:', r.stderr[-800:])

    by_path = {r['path']: r for r in inv}
    for line in r.stdout.splitlines():
        if not line.strip(): continue
        rec = json.loads(line)
        tmap = {t['name']: t for t in rec['tables']}
        dst = by_path.get(rec['path'])
        if not dst: continue
        for t in dst.get('tables', []):
            s = tmap.get(t['name'])
            if s:
                t['nrows'] = s['nrows']; t['bytes'] = s['bytes']
                t['max_id'] = s['max_id']; t['max_ts'] = s['max_ts']
                t['col_types'] = s.get('col_types', {})
                t['col_decl'] = s.get('col_decl', {})
        dst['size'] = rec['size']; dst['mtime'] = rec['mtime']

    json.dump(inv, open(os.path.join(DATA, 'inventory.json'), 'w'), ensure_ascii=False, indent=1)
    mixed = 0
    for r in inv:
        for t in r.get('tables', []):
            for types in (t.get('col_types') or {}).values():
                if len(types) > 1: mixed += 1
    print('mixed-affinity columns:', mixed)

if __name__ == '__main__':
    main()
