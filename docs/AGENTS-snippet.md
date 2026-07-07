# AGENTS.md snippet for Codex

To let Codex (or any agent without a SKILL mechanism) use maya-cli, paste the
block below into your project's `AGENTS.md`.
Replace `<REPO>` with the absolute path of this repository (e.g. `C:/Users/you/dev/maya-cli`).

```markdown
## Operating Maya (maya-cli)

A CLI is available that executes MEL / Python inside a running Autodesk Maya.

- Invocation: `node <REPO>/plugin/dist/maya-cli.cjs <command>`
- Port resolution: `--port`/`-p` > env var MAYA_CLI_PORT > default 50007.
  When multiple Maya instances are running, ask the user which port to use.
- Always run `ping` first to verify connectivity: `node <REPO>/plugin/dist/maya-cli.cjs ping -p 50007`
- If it fails, run `ports` to probe candidates (50007, 4434, 4435, 7001). Note: `ports`
  exits 2 when no Maya is found, but still prints the classification table.
  If nothing responds, ask the user to run this in Maya's Script Editor (MEL tab):
  `commandPort -name ":50007";`
  If a port is open but unresponsive, Maya may have stalled while idle — first ask the
  user to click the Maya window once and retry. If that doesn't help, reopen the port:
  `commandPort -cl -name ":50007"; commandPort -name ":50007";`
- Examples:
  - `node <REPO>/plugin/dist/maya-cli.cjs exec -p 50007 "import maya.cmds as cmds; print(cmds.ls(sl=True))"`
  - MEL: `... exec --lang mel "about -version"`
  - Multi-line scripts via file: `... exec --file script.py`
  - Machine-readable: `... exec --json "..."` → single-line JSON `{ok, result, stdout, stderr, traceback, ...}`
- Exit codes: 0=success / 1=error inside Maya (traceback on stderr) / 2=connection refused /
  3=connected but no reply / 4=usage error
- Rules:
  - Python `print()` is captured and returned, but MEL `print` / `cmds.warning()` are NOT
    (they go to Maya's Script Editor)
  - Code runs on Maya's main thread. Never send blocking code. For long operations set
    `--timeout <sec>` (default 30s)
  - Each execution gets a fresh namespace — include imports in every snippet
  - Maya's state can change between calls (the user works in parallel). Verify with
    `cmds.objExists(...)` before operating on nodes
  - Code containing quotes or multiple lines breaks easily under PowerShell/cmd quoting —
    pass it via `--file` or stdin instead
  - Use `ensure_ascii=False` when returning non-ASCII text via `json.dumps`
  - `--raw` sends the command inline (no temp-file transport): commands over ~4KB may be
    silently truncated by the commandPort buffer. Prefer normal `exec`
  - Only run scene-modifying operations when the user explicitly requests them. Always
    confirm before `file` commands (save/open/new)
```
