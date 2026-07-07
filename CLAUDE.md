# maya-cli

A CLI that connects to Autodesk Maya's commandPort over TCP, executes MEL / Python, and returns the result. Built for Claude Code / Codex to operate Maya through a SKILL. Zero runtime dependencies (Node >= 18.11 only).

## Commands

```bash
npm run typecheck   # tsc --noEmit
npm test            # tsc -p tsconfig.test.json && node --test (fake commandPort server, no Maya required)
npm run build       # esbuild → plugin/dist/maya-cli.cjs (single-file bundle)
npm run verify      # typecheck + build + test — run before committing
```

`.npmrc` sets `ignore-scripts=true` (supply-chain hardening), which also disables this project's own npm lifecycle hooks (`pre*`/`post*`/`prepublishOnly`). Never rely on hooks — put every step directly in the script body, as `test` does.

**`plugin/dist/maya-cli.cjs` is a committed artifact** (required so marketplace installs work without npm install). Always run `npm run build` and commit the bundle alongside any `src/` changes.

## Architecture

```
src/index.ts        Entry point. util.parseArgs subcommand dispatch, exit code contract
src/client.ts       TCP send/receive. Dual timeouts (connect / reply), error classification (refused/reset/silent)
src/protocol.ts     Core. Bootstrap generation, MEL wrapper builder, sentinel reply parser
src/commands/       exec / ping / ports subcommands
src/output.ts       Human-readable / --json output rendering
src/errors.ts       MayaCliError (exitCode + actionable guidance text)
plugin/             Claude Code plugin (SKILL.md + dist bundle). Repo root is the marketplace
test/fake-maya.ts   Fake commandPort using node:net (simulates silent / reply / reset behaviors)
```

### Protocol Invariants (handle with care when modifying)

- What we send to Maya is always a single MEL statement: `python("exec(b64decode(...)) or _MAYA_CLI_OUT");`. The base64 portion never contains characters requiring MEL string escaping
- **User code is NEVER sent inline**. Exceeding the commandPort `-bufferSize` (default 4096) causes **silent truncation**, not rejection — so user code always travels via a temp file (UTF-8 JSON `{code, lang}`). Only the fixed-length ping bootstrap is sent inline
- Replies are detected by regex-scanning for the `MAYACLI1:<base64(JSON envelope)>` sentinel. Never use a "read until first NUL" approach (`-echoOutput` and warning lines produce multiple messages)
- Both request and response use base64(UTF-8). This is a **correctness requirement** to prevent mojibake in cp932 environments, not an optimization
- Exit code contract: 0 success / 1 Maya execution error / 2 connection refused / 3 connected but no reply / 4 usage error. Keep this in sync with the SKILL, AGENTS snippet, and README tables at all times

### Agent-Facing Documentation Sync

`plugin/skills/maya-cli/SKILL.md` (Claude Code) and `docs/AGENTS-snippet.md` (Codex) describe the same operational rules. When updating one, update the other. After changing the SKILL, run `claude plugin update maya-cli` to apply to locally installed plugins.

## Live Testing

Maya must have a MEL-sourceType commandPort open:

```mel
commandPort -name ":50007";
```

```bash
node plugin/dist/maya-cli.cjs ping            # health check (default port 50007, override with -p)
node plugin/dist/maya-cli.cjs ports           # probe and classify candidate ports
node plugin/dist/maya-cli.cjs exec "1+1"      # → Result: 2
```

Known behavior: if a port is open but unresponsive (exit 3), Maya may have stalled while idle. Clicking the Maya window unblocks it.

If you execute code that modifies the scene, always clean up afterward (delete test nodes). The user's work scene may be open — never run `file` commands (new/open/save) unless explicitly instructed.
