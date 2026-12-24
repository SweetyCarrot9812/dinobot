from pathlib import Path
import hashlib, json, subprocess, datetime
root = Path(__file__).resolve().parents[4]
out = Path(__file__).resolve().parent
paths = ['src/core/ui-contract.ts','src/core/dag-view.ts','src/tui/panes/dag.ts','src/tui/app.ts','test/dag-view.test.ts','test/tui-dag.test.ts','test/tui-dag-screen.test.ts']
pins = {}
for rel in paths:
    raw = (root / rel).read_bytes()
    dest = out / 'preimages' / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    assert not dest.exists(), str(dest)
    dest.write_bytes(raw)
    assert dest.read_bytes() == raw
    pins[rel] = {'sha256':hashlib.sha256(raw).hexdigest(),'bytes':len(raw),'crlf':raw.count(b'\r\n'),'lf':raw.count(b'\n')}
(out/'preimage-pins.json').write_text(json.dumps(pins,indent=2))
for name,args in [('git-status-before.txt',['git','status','--short']),('git-diff-before.patch',['git','diff','--',*paths])]:
    r=subprocess.run(args,cwd=root,capture_output=True)
    (out/name).write_bytes(r.stdout+b'\nSTDERR\n'+r.stderr)
    assert r.returncode == 0
print(json.dumps(pins,indent=2))
