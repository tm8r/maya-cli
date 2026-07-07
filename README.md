# maya-cli

A CLI that connects to Autodesk Maya's commandPort over TCP, executes MEL / Python code, and returns the result (return value, stdout, traceback).

Designed for AI coding agents (Claude Code, Codex) to operate Maya through a SKILL, but works equally well as a standalone CLI. Zero runtime dependencies — only Node.js (>= 18.11) required.

[日本語版 README はこちら](README.ja.md)

## Setup

### 1. Maya: Open a commandPort

In Maya's Script Editor (MEL tab):

```mel
commandPort -name ":50007";
```

To open it automatically on startup, add the above to `userSetup.mel`, or add to `userSetup.py`:

```python
import maya.cmds as cmds

def _open_command_port():
    if not cmds.commandPort(":50007", q=True):
        cmds.commandPort(name=":50007")

cmds.evalDeferred(_open_command_port)
```

> When running multiple Maya instances, open a different port on each (50007, 50008, ...) and specify which one to connect to with `--port`.

### 2. CLI

#### Claude Code (plugin marketplace — recommended)

```
/plugin marketplace add <path or URL of this repository>
/plugin install maya-cli@maya-tools
```

This installs both the SKILL and the pre-built CLI so agents can use `maya-cli` immediately. After updating the SKILL or CLI source, run `claude plugin update maya-cli` to apply changes.

#### Standalone CLI

```
npm install    # devDependencies only
npm run build  # generates plugin/dist/maya-cli.cjs (already committed in the repo)
node plugin/dist/maya-cli.cjs --help
```

`npm install -g .` makes the `maya-cli` command available globally.

#### Codex

Copy the block from [docs/AGENTS-snippet.md](docs/AGENTS-snippet.md) into your project's `AGENTS.md`.

## Usage

```bash
# Health check — returns Maya version, scene name, and PID
maya-cli ping -p 50007

# Execute Python (default language)
maya-cli exec -p 50007 "import maya.cmds as cmds; print(cmds.ls(sl=True))"

# Expressions return their evaluated value
maya-cli exec "1 + 1"          # → Result: 2

# Execute MEL
maya-cli exec --lang mel "about -version"

# Multi-line scripts via file or stdin
maya-cli exec --file script.py
echo "print('hello')" | maya-cli exec

# Machine-readable single-line JSON output
maya-cli exec --json "print('hi')"

# Probe candidate ports and classify them (identify which Maya is on which port)
maya-cli ports
```

Port resolution order: `--port` > env var `MAYA_CLI_PORT` > default `50007`.

### Exit Codes

| Code | Meaning |
|------|---------|
| 0 | Success |
| 1 | Execution error inside Maya (traceback on stderr) |
| 2 | Connection refused (Maya not running / wrong port) |
| 3 | Connected but no reply (stale listener / `-noreturn` port / Maya busy) |
| 4 | Usage error |

`ports` exits 2 when none of the candidate ports is a Maya commandPort (the classification table is still printed).

## How It Works

- User code is written to a temp file (UTF-8 JSON) and only a small, fixed-length bootstrap is sent to Maya. This avoids the commandPort `-bufferSize` limit (default 4096 bytes — exceeding it causes **silent truncation**, not rejection).
- Inside Maya, stdout/stderr are captured and the result is returned as a base64(JSON) envelope. Both request and response use base64(UTF-8), ensuring non-ASCII characters (e.g. Japanese node names, paths, tracebacks) survive regardless of the console code page.
- Replies are detected by scanning for the `MAYACLI1:` sentinel, making the protocol immune to `-echoOutput` chatter and warning lines.

### Limitations

- Python `print()` output is captured and returned, but MEL `print` / `cmds.warning()` output goes to Maya's Script Editor only — it is not sent back over the socket.
- Code runs on Maya's main thread. For long-running operations, set `--timeout <sec>` (default 30s, `0` for unlimited).
- The target port must be a MEL-sourceType commandPort (Maya's default).

## Security

commandPort is **unauthenticated remote code execution**. Always bind to `127.0.0.1` (the default) — never open a port with `commandPort -name "0.0.0.0:..."`.

## Development

```bash
npm install
npm run typecheck
npm test          # node:test + fake commandPort server (no Maya required)
npm run build     # esbuild → plugin/dist/maya-cli.cjs (committed artifact)
```

### Project Structure

```
.claude-plugin/marketplace.json   # Exposes this repo as a marketplace
plugin/                           # Claude Code plugin
├── .claude-plugin/plugin.json
├── skills/maya-cli/SKILL.md      # Agent-facing usage rules & troubleshooting
└── dist/maya-cli.cjs             # Pre-built single-file CLI (committed)
src/                              # TypeScript source
├── index.ts                      # CLI entry, arg parsing, exit codes
├── client.ts                     # TCP communication, timeouts, error classification
├── protocol.ts                   # Bootstrap generation, reply parser (core)
└── commands/                     # exec / ping / ports
test/                             # Unit tests (fake commandPort server)
docs/AGENTS-snippet.md            # Copy-paste block for Codex AGENTS.md
```

After changing `src/`, run `npm run build` and commit `plugin/dist/maya-cli.cjs` alongside your source changes.
