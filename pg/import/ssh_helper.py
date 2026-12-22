#!/usr/bin/env python3
"""SSH helper for cheap-7 (platform data) / cheap-8 (PG node). Reads creds from secrets json.
Never prints passwords. Tailscale IPs are used because public SSH ports are refused."""
import json, os, subprocess

_SECRETS = os.path.expanduser('~/finddata/secrets/ssh-config.json')
# cheap-7 runs the platform pod (hostPath /opt/platform); cheap-8 runs postgres-0.
_HOST = {
    'cheap-7': '100.64.0.14',
    'cheap-8': '100.64.0.15',
}

def _cred(name):
    cfg = json.load(open(_SECRETS))
    return [x for x in cfg if x['name'] == name][0]

def ssh(node, remote_cmd, timeout=120, capture=True):
    c = _cred(f'china-{node}')
    ip = _HOST[node]
    cmd = ['sshpass', '-p', c['password'], 'ssh',
           '-o', 'StrictHostKeyChecking=no', '-o', 'ConnectTimeout=10',
           '-o', 'LogLevel=ERROR',
           f"{c['username']}@{ip}", '-p', '22', remote_cmd]
    return subprocess.run(cmd, capture_output=capture, text=True, timeout=timeout)

def scp_to(node, local, remote):
    c = _cred(f'china-{node}')
    ip = _HOST[node]
    cmd = ['sshpass', '-p', c['password'], 'scp',
           '-o', 'StrictHostKeyChecking=no', '-o', 'LogLevel=ERROR',
           local, f"{c['username']}@{ip}:{remote}"]
    return subprocess.run(cmd, capture_output=True, text=True, timeout=120)

if __name__ == '__main__':
    r = ssh('cheap-7', 'hostname && df -h / | tail -1')
    print(r.stdout, r.stderr)
