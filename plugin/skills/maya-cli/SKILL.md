---
name: maya-cli
description: Execute MEL or Python inside a running Autodesk Maya session via commandPort. Use when the user asks to inspect, modify, or automate a Maya scene, run MEL/Python in Maya, query scene contents (nodes, attributes, animation), or debug Maya scripts against the live application.
---

# maya-cli — Execute MEL / Python in a running Maya

A CLI that connects to Maya's commandPort over TCP, executes code, and returns the result (return value, stdout, traceback).

## Invocation

```
node "${CLAUDE_PLUGIN_ROOT}/dist/maya-cli.cjs" <command> [options]
```

No npm install required (single-file bundle). In the examples below, `maya-cli` refers to the full command above.

## Port Resolution

- Priority: `--port`/`-p` flag > env var `MAYA_CLI_PORT` > default `50007`
- When multiple Maya instances are running, ask the user which port (= which Maya) to use, or run `ports` to identify them (`ping`/`ports` return PID and scene name)

## Workflow

1. **Always `ping` first** to verify connectivity:
   ```
   maya-cli ping -p 50007
   ```
2. If ping fails, run `maya-cli ports` to probe candidates (50007, 4434, 4435, 7001)
3. If no port responds, ask the user to run this in Maya's Script Editor (MEL tab):
   ```mel
   commandPort -name ":50007";
   ```
   If the port is open but unresponsive (exit 3), Maya may have stalled while idle. **Ask the user to click the Maya window once, then retry**. If that doesn't help, reopen the port:
   ```mel
   commandPort -cl -name ":50007"; commandPort -name ":50007";
   ```
4. Once connectivity is confirmed, use `exec` to run code

## Examples

```bash
# Python (default): list selected nodes
maya-cli exec -p 50007 "import maya.cmds as cmds; print(cmds.ls(sl=True))"

# Expressions return their evaluated value
maya-cli exec "1 + 1"                      # → Result: 2

# Execute MEL
maya-cli exec --lang mel "about -version"

# Multi-line scripts via file (no length limit, no escaping issues)
maya-cli exec --file script.py

# Structured data via json.dumps — use ensure_ascii=False for non-ASCII characters
maya-cli exec "
import json
import maya.cmds as cmds
print(json.dumps({'roots': cmds.ls(assemblies=True)}, ensure_ascii=False))
"

# Pipe from stdin
echo "print('hello')" | maya-cli exec

# Machine-readable JSON output (recommended when parsing results programmatically)
maya-cli exec --json "import maya.cmds as cmds; print(cmds.about(v=True))"
# → {"ok":true,"result":null,"stdout":"2025\n","stderr":"","traceback":"","truncated":false,"port":50007,"elapsedMs":12}
```

## Exit Codes

| Code | Meaning | Action |
|------|---------|--------|
| 0 | Success | — |
| 1 | Execution error inside Maya (traceback on stderr) | Fix the code |
| 2 | Connection refused (Maya not running / wrong port) | Verify Maya is running, run `ports`, ask user to open commandPort |
| 3 | Connected but no reply (stale listener / -noreturn / Maya busy) | Reopen commandPort, increase `--timeout` |
| 4 | Usage error | See `--help` |

Note: `ports` exits 2 when none of the candidates is a Maya commandPort — it still prints the classification table, so read stdout before concluding "connection refused".

## Rules & Limitations

- **Python `print()` is captured and returned, but MEL `print` / `cmds.warning()` / `MGlobal.displayInfo()` are NOT** — they go to Maya's Script Editor. If output appears "missing", switch to Python `print()`
- For structured data, use `print(json.dumps(...))` on the Maya side and parse stdout — this is the most reliable approach (`result` is a Python `repr()` string)
- Code runs on **Maya's main thread**. Never send infinite loops or long-blocking code. For long operations, set `--timeout <sec>` explicitly (default 30s, `0` for unlimited)
- Each execution gets a fresh namespace. State does not persist between calls — always include `import maya.cmds as cmds` in every snippet
- **Maya's state can change between calls**. The user works in Maya in parallel — opening a scene or creating a new one can remove previously created nodes. Never assume state from a previous call; always verify with `cmds.objExists(...)` before operating on or deleting nodes
- **Beware of shell quoting**: double quotes and multi-line code passed inline on PowerShell or cmd can break. For code longer than one line or containing quotes/special characters, use `--file` or stdin (inline multi-line strings work fine from Bash)
- The target port must be a **MEL-sourceType commandPort** (Maya's default). Connecting to a python-sourceType port will produce a hint message
- `--raw` is an escape hatch that sends the command **inline** (bypassing the temp-file transport): commands larger than ~4KB may be **silently truncated** by the commandPort buffer, and the reply is printed verbatim. Prefer normal `exec` unless you specifically need raw wire behavior
- Only execute scene-modifying operations (creating/deleting nodes, saving) when the user explicitly requests it. `file` commands (save/open/new) are destructive — always confirm first
