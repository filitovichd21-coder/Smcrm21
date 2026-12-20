#!/usr/bin/env python3
"""Validate installer payloads or poll GitHub for a fresh owner approval."""
import sys, json, re, subprocess, tempfile, hashlib, datetime, urllib.request, fcntl
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = 'filitovichd21-coder/Smcrm21'
OWNER = REPO.split('/')[0]
WORKFLOW = '.github/workflows/approval.yml'
STATE = Path('/var/lib/sm-release')
API = 'https://api.github.com/repos/' + REPO

def require(ok, why):
    if not ok:
        raise ValueError(why)

def fetch(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent':'sm-release/1'}), timeout=20) as response:
        data = response.read(4000001)
    require(len(data) <= 4000000, 'unexpected download size')
    return data

def extract(source, directory):
    for name in ('server.js','public/index.html','package.json'):
        pattern = rb"^cat > " + re.escape(name.encode()) + rb" <<'SM_EOF'\n(.*?)^SM_EOF$"
        blocks = re.findall(pattern, source, re.M | re.S)
        require(len(blocks)==1 and blocks[0], 'bad payload: '+name)
        path = directory / name
        path.parent.mkdir(exist_ok=True)
        path.write_bytes(blocks[0])
        print(name, hashlib.sha256(blocks[0]).hexdigest(), flush=True)
    require(json.loads((directory/'package.json').read_bytes())['type']=='module','module required')

def approved(run, now):
    rev = run.get('head_sha','')
    return (bool(re.fullmatch('[0-9a-f]{40}',rev))
        and run['path']==WORKFLOW and run['head_branch']=='main'
        and run['event']=='workflow_dispatch' and run['run_attempt']==1
        and run['status']=='completed' and run['conclusion']=='success'
        and run['repository']['full_name']==run['head_repository']['full_name']==REPO
        and run['actor']['login']==run['triggering_actor']['login']==OWNER
        and run['display_title']=='SM-CRM deploy '+rev
        and 0 <= now-datetime.datetime.fromisoformat(run['created_at'].replace('Z','+00:00')).timestamp() <= 1800)

def poll(directory):
    with (STATE/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX | fcntl.LOCK_NB)
        runs=json.loads(fetch(API+'/actions/workflows/approval.yml/runs?event=workflow_dispatch&branch=main&per_page=1'))['workflow_runs']
        now=datetime.datetime.now(datetime.timezone.utc).timestamp()
        if not runs or not approved(runs[0],now):
            return
        run=runs[0]
        rev=run['head_sha']
        marker=STATE/str(int(run['id']))
        if marker.exists():
            return
        require(datetime.datetime.fromisoformat(run['created_at'].replace('Z','+00:00')).timestamp() > (STATE/'enabled').stat().st_mtime, 'approval predates activation')
        require(json.loads(fetch(API+'/commits/main'))['sha']==rev,'main has moved')
        base='https://raw.githubusercontent.com/'+REPO+'/'+rev+'/'
        require(fetch(base+WORKFLOW)==(ROOT/'approval.yml').read_bytes(),'workflow changed')
        extract(fetch(base+'install.sh'),directory)
        marker.touch(exist_ok=False)
        subprocess.run(['bash',str(ROOT/'apply.sh'),str(directory),rev],check=True)
        marker.write_text(rev+' OK\n')

if __name__=='__main__':
    with tempfile.TemporaryDirectory() as tmp:
        directory=Path(tmp)
        if sys.argv[1:]==['check']:
            extract(Path('install.sh').read_bytes(),directory)
            subprocess.run(['node','--check','server.js'],cwd=tmp,check=True)
        elif sys.argv[1:]==['poll']:
            poll(directory)
        else:
            sys.exit('usage: approval.py check | poll')
