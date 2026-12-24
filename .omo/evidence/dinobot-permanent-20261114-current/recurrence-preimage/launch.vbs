Option Explicit
Dim sh, env, root, core, exe, app, preflight
Set sh = CreateObject("WScript.Shell")
Set env = sh.Environment("PROCESS")
root = "C:\Users\tkand\AppData\Local\Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Local\dinobot-desktop"
core = "C:\Users\tkand\AppData\Local\Packages\OpenAI.Codex_2p2nqsd0c76g0\LocalCache\Local\dinobot"
env("DINOBOT_CONFIG") = core & "\dinobot.yaml"
env("DINOBOT_BIN") = core & "\source\src\main.ts"
env("DINOBOT_USER_DATA") = root & "\user-data"
env("DINOBOT_NO_UPDATE_CHECK") = "1"
env("DINOBOT_API_PORT") = "18786"
env("PATH") = core & "\runtime\bun-windows-x64-baseline;" & env("PATH")
env.Remove "ELECTRON_RUN_AS_NODE"
env.Remove "DINOBOT_DESKTOP_DEV_URL"
env.Remove "DINOBOT_PERF"
exe = root & "\source\apps\desktop\node_modules\electron\dist\electron.exe"
app = root & "\source\apps\desktop"
sh.CurrentDirectory = app
If Not CreateObject("Scripting.FileSystemObject").FileExists(exe) Then
  MsgBox "Dinobot Desktop runtime is missing: " & exe, 16, "Dinobot Desktop"
  WScript.Quit 1
End If
preflight = sh.Run("powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File """ & core & "\wait-ouroboros.ps1""", 0, True)
If preflight <> 0 Then
  MsgBox "Ouroboros MCP did not become ready. Check the Ouroboros MCP HTTP Server scheduled task and its logs.", 16, "Dinobot Desktop"
  WScript.Quit preflight
End If
sh.Run """" & exe & """ """ & app & """", 1, False
