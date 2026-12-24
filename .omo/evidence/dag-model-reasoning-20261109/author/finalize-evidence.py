from pathlib import Path
import json, hashlib, difflib, subprocess, ast
out=Path(__file__).resolve().parent
root=out.parents[3]
pins=json.loads((out/'preimage-pins.json').read_text(encoding='utf-8'))
patches=json.loads((out/'patches.json').read_text(encoding='utf-8')) | json.loads((out/'test-patches.json').read_text(encoding='utf-8'))
# Reconstruct only the exact authorized transformations from preserved raw preimages.
final={}; chunks=[]
for rel, edits in patches.items():
    before=(out/'preimages'/rel).read_bytes()
    assert hashlib.sha256(before).hexdigest()==pins[rel]['sha256']
    eol='\r\n' if b'\r\n' in before else '\n'
    expected=before.decode('utf-8')
    for edit in edits:
        old=edit['old'].replace('\n',eol); new=edit['new'].replace('\n',eol)
        assert expected.count(old)==1
        expected=expected.replace(old,new,1)
    if rel=='test/tui-dag-screen.test.ts':
        tree=ast.parse((out/'add-screen-flow.py').read_text(encoding='utf-8'))
        extra=next(ast.literal_eval(n.value) for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='extra' for t in n.targets))
        old='import { expect, test } from "bun:test";'
        expected=expected.replace(old,old+'\r\n'+extra.replace('\n','\r\n'),1)
        insert=next(n.value for n in ast.walk(tree) if isinstance(n,ast.Constant) and isinstance(n.value,str) and n.value.startswith('test("projection reaches'))
        anchor='test("/dag exposes full planned model'
        expected=expected.replace(anchor,insert.replace('\n','\r\n')+anchor,1)
    actual=(root/rel).read_bytes()
    assert expected.encode('utf-8')==actual, 'Foreign/outside-hunk bytes changed: '+rel
    final[rel]={'sha256':hashlib.sha256(actual).hexdigest(),'bytes':len(actual),'crlf':actual.count(b'\r\n'),'lf':actual.count(b'\n'),'rawReconstructionMatches':True}
    chunks.extend(difflib.unified_diff(before.decode('utf-8').splitlines(keepends=True),actual.decode('utf-8').splitlines(keepends=True),fromfile='preimage/'+rel,tofile='current/'+rel))
(out/'author-only.patch').write_bytes(''.join(chunks).encode('utf-8'))
(out/'final-pins.json').write_text(json.dumps(final,indent=2),encoding='utf-8')
for name,args in [('git-status-after.txt',['git','status','--short']),('git-diff-check-crlf.txt',['git','-c','core.whitespace=blank-at-eol,blank-at-eof,space-before-tab,cr-at-eol','diff','--check','--',*patches]),('closure-search.txt',['git','grep','-n','-E',r'DagNodeView|dagView\(|activeDagView\(','--','src','test'])]:
    r=subprocess.run(args,cwd=root,capture_output=True)
    (out/name).write_bytes(r.stdout+b'\nSTDERR\n'+r.stderr+b'\nEXIT '+str(r.returncode).encode())
    assert r.returncode==0, (name,r.returncode)
print(json.dumps(final,indent=2))
