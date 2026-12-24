from pathlib import Path
import sys, json, hashlib, subprocess, datetime, ctypes, time
out = Path(__file__).resolve().parent
root = out.parents[3]
bun = root.parent/'runtime/bun-windows-x64-baseline/bun.exe'
class MemoryStatus(ctypes.Structure):
    _fields_ = [('length',ctypes.c_ulong),('load',ctypes.c_ulong),('total',ctypes.c_ulonglong),('avail',ctypes.c_ulonglong),('pageTotal',ctypes.c_ulonglong),('pageAvail',ctypes.c_ulonglong),('virtualTotal',ctypes.c_ulonglong),('virtualAvail',ctypes.c_ulonglong),('extended',ctypes.c_ulonglong)]
def memory():
    m=MemoryStatus();m.length=ctypes.sizeof(m)
    assert ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m))
    return {'at':datetime.datetime.now(datetime.timezone.utc).isoformat(),'loadPercent':m.load,'totalBytes':m.total,'availableBytes':m.avail,'usedPercent':100*(1-m.avail/m.total)}
def sha(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def pins():
    files=[p for folder in ['src','test'] for p in (root/folder).rglob('*.ts')]
    files += [root/'package.json',root/'tsconfig.json',root/'bun.lock',root/'node_modules/typescript/lib/tsc.js']
    return {str(p.relative_to(root)):sha(p) for p in files if p.exists()}
mode = sys.argv[1]
label = sys.argv[2]
cmd = [str(bun), 'test', 'test/dag-view.test.ts','test/tui-dag.test.ts','test/tui-dag-screen.test.ts'] if mode == 'test' else [str(bun), str(root/'node_modules/typescript/bin/tsc'), '--noEmit']
if mode == 'extra': cmd = [str(bun),'test','test/tui-slash.test.ts','test/tui-picker.test.ts','test/tui-state.test.ts']
meta={'mode':mode,'cwd':str(root),'command':cmd,'start':datetime.datetime.now(datetime.timezone.utc).isoformat(),'memory':memory(),'runtime':str(bun),'runtimeSha256':sha(bun),'runtimeVersion':subprocess.run([str(bun),'--version'],capture_output=True,text=True).stdout.strip()}
if mode == 'typecheck': meta['compilerSha256']=sha(root/'node_modules/typescript/bin/tsc')
before=pins();(out/(label+'-input-pins.json')).write_text(json.dumps(before,indent=2),encoding='utf-8')
print(json.dumps(meta),flush=True)
t=time.monotonic()
try:
    r=subprocess.run(cmd,cwd=root,capture_output=True,timeout=110)
    (out/(label+'.stdout.log')).write_bytes(r.stdout)
    (out/(label+'.stderr.log')).write_bytes(r.stderr)
    meta['exit']=r.returncode
except subprocess.TimeoutExpired as e:
    (out/(label+'.stdout.log')).write_bytes(e.stdout or b'')
    (out/(label+'.stderr.log')).write_bytes(e.stderr or b'')
    meta['exit']='timeout'
meta['seconds']=time.monotonic()-t;meta['end']=datetime.datetime.now(datetime.timezone.utc).isoformat()
after=pins();meta['changedInputs']=[p for p in before.keys()|after.keys() if before.get(p)!=after.get(p)]
(out/(label+'.json')).write_text(json.dumps(meta,indent=2),encoding='utf-8')
print(json.dumps(meta),flush=True)
print((out/(label+'.stdout.log')).read_text(encoding='utf-8',errors='replace')[-15000:])
print((out/(label+'.stderr.log')).read_text(encoding='utf-8',errors='replace')[-24000:])
sys.exit(0 if meta['exit']==0 else 1)
