from pathlib import Path
import hashlib,json
out=Path(__file__).resolve().parent
root=out.parents[3]
p=root/"test/tui-dag-screen.test.ts"
raw=p.read_bytes()
assert hashlib.sha256(raw).hexdigest()=="0cf5d82ab8da8103239c15f0e79d4594ecf00131c6ad32b6b825364409c4d794"
s=raw.decode("utf-8")
old="import { expect, test } from \"bun:test\";"
extra="import { createRun } from \"../src/core/dag.ts\";\nimport { dagView } from \"../src/core/dag-view.ts\";\n"
s=s.replace(old,old+"\r\n"+extra.replace("\n","\r\n"),1)
anchor='test("/dag exposes full planned model'
assert s.count(anchor)==1
s=s.replace(anchor,"test(\"projection reaches the pending compact pane and /dag model details without spawning a child\", () => {\n\tconst { chat } = app();\n\ttry {\n\t\tconst run = createRun(\"projection-screen\", { nodes: [\n\t\t\t{ id: \"author\", kind: \"delegate\", route: \"provider/model\", reasoning: \"high\" },\n\t\t\t{ id: \"review\", kind: \"verify\", covers: [\"R\"] },\n\t\t], edges: [[\"author\", \"review\"]], goal: { requirements: [\"R\"] } }, 0);\n\t\tchat.chat.apply(snapshot(dagView(run)));\n\t\tconst rendered = frame(chat.screen, 140, 34).join(\"\\n\");\n\t\texpect(rendered).toContain(\"plan model: provider/model · reasoning: high\");\n\t\texpect(rendered).toContain(\"ready\");\n\t\tchat.screen.prompt.onSubmit?.(\"/dag\");\n\t\tconst picker = chat.screen.tui.modal?.component as Picker;\n\t\texpect(picker.selected?.description).toContain(\"model (plan): provider/model · reasoning (plan): high\");\n\t\tpicker.handleInput(\"\\x04\");\n\t\texpect(chat.chat.data.blocks.at(-1)).toMatchObject({ kind: \"notice\", text: \"node author\\nmodel (plan): provider/model · reasoning (plan): high · actual execution: unknown\" });\n\t} finally {\n\t\tchat.screen.tui.modal?.component.cancel();\n\t\tchat.screen.stop();\n\t}\n});\n\n".replace("\n","\r\n")+anchor,1)
assert p.read_bytes()==raw
p.write_bytes(s.encode("utf-8"))
print(hashlib.sha256(p.read_bytes()).hexdigest())
