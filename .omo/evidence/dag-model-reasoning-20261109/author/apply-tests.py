from pathlib import Path
import json, hashlib
out = Path(__file__).resolve().parent
root = out.parents[3]
patches = json.loads((out/"test-patches.json").read_text())
pins = json.loads((out/"preimage-pins.json").read_text())
pending = []
for rel, edits in patches.items():
    path = root/rel
    raw = path.read_bytes()
    assert hashlib.sha256(raw).hexdigest() == pins[rel]["sha256"], "CAS mismatch: " + rel
    eol = "\r\n" if b"\r\n" in raw else "\n"
    value = raw.decode("utf-8")
    for edit in edits:
        old = edit["old"].replace("\n", eol)
        new = edit["new"].replace("\n", eol)
        assert value.count(old) == 1, (rel, old, value.count(old))
        value = value.replace(old, new, 1)
    updated = value.encode("utf-8")
    pending.append((path,raw,updated))
for path,raw,updated in pending:
    assert path.read_bytes() == raw, "concurrent edit: " + str(path)
    path.write_bytes(updated)
    assert path.read_bytes() == updated
    print(path, hashlib.sha256(updated).hexdigest())
