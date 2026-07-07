/**
 * Wire protocol between the CLI and Maya's commandPort.
 *
 * Everything is sent to a MEL-sourceType commandPort as a single MEL statement:
 *   python("exec(__import__('base64').b64decode('<B64>').decode('utf-8'), globals()) or _MAYA_CLI_OUT");
 *
 * The base64 alphabet contains no characters that need MEL string escaping, and
 * the payload stays well under the default -bufferSize of 4096 because user code
 * travels via a temp file, never inline.
 *
 * The bootstrap running inside Maya sets `_MAYA_CLI_OUT` to
 * "MAYACLI1:" + base64(JSON(envelope)) which comes back as the command's return
 * value. Replies are scanned for that sentinel, so -echoOutput chatter, warning
 * lines and multi-chunk replies do not break framing. Base64(UTF-8) on both legs
 * keeps Japanese text intact regardless of the console/Maya code page.
 */

export const SENTINEL = "MAYACLI1";
const SENTINEL_RE = /MAYACLI1:([A-Za-z0-9+/=]+)/g;

export type Lang = "mel" | "python";

export interface Envelope {
  ok: boolean;
  result: unknown;
  stdout: string;
  stderr: string;
  traceback: string;
  truncated: boolean;
}

export interface ExecPayload {
  code: string;
  lang: Lang;
}

/** Max captured stdout/stderr characters returned from Maya. */
const OUTPUT_LIMIT = 1048576;

function melWrap(pythonSource: string): string {
  const b64 = Buffer.from(pythonSource, "utf-8").toString("base64");
  return `python("exec(__import__('base64').b64decode('${b64}').decode('utf-8'), globals()) or _MAYA_CLI_OUT");`;
}

/**
 * Bootstrap that reads {code, lang} JSON from a temp file (written by the CLI,
 * UTF-8), executes it with stdout/stderr captured, and stores the envelope in
 * _MAYA_CLI_OUT. The temp file is deleted Maya-side in `finally`.
 */
function execBootstrap(tempFilePath: string): string {
  // JSON.stringify produces a valid Python string literal for Windows paths
  // (backslash and non-ASCII escapes are shared syntax).
  const pathLiteral = JSON.stringify(tempFilePath);
  return `
import base64 as _b64, json as _json, io as _io, os as _os, traceback as _tb, contextlib as _ctx
_p = ${pathLiteral}
_env = {"ok": True, "result": None, "stdout": "", "stderr": "", "traceback": "", "truncated": False}
_out = _io.StringIO(); _err = _io.StringIO()
try:
    with open(_p, "rb") as _f:
        _payload = _json.loads(_f.read().decode("utf-8"))
    with _ctx.redirect_stdout(_out), _ctx.redirect_stderr(_err):
        if _payload["lang"] == "mel":
            import maya.mel as _mel
            _r = _mel.eval(_payload["code"])
            if _r is not None:
                _env["result"] = _r
        else:
            _ns = {"__name__": "__maya_cli__"}
            try:
                _c = compile(_payload["code"], "<maya-cli>", "eval")
            except SyntaxError:
                _c = None
            if _c is not None:
                _r = eval(_c, _ns)
                if _r is not None:
                    _env["result"] = repr(_r)
            else:
                exec(compile(_payload["code"], "<maya-cli>", "exec"), _ns)
except BaseException:
    # BaseException, not Exception: user code calling sys.exit() must still
    # produce an envelope instead of surfacing as a no-reply/MEL error.
    _env["ok"] = False
    _env["traceback"] = _tb.format_exc()
finally:
    _env["stdout"] = _out.getvalue()
    _env["stderr"] = _err.getvalue()
    if isinstance(_env["result"], str) and len(_env["result"]) > ${OUTPUT_LIMIT}:
        _env["result"] = _env["result"][:${OUTPUT_LIMIT}]
        _env["truncated"] = True
    for _k in ("stdout", "stderr", "traceback"):
        if len(_env[_k]) > ${OUTPUT_LIMIT}:
            _env[_k] = _env[_k][:${OUTPUT_LIMIT}]
            _env["truncated"] = True
    try:
        _os.remove(_p)
    except Exception:
        pass
_MAYA_CLI_OUT = "${SENTINEL}:" + _b64.b64encode(_json.dumps(_env, default=str).encode("utf-8")).decode("ascii")
`.trim();
}

const PING_BOOTSTRAP = `
import base64 as _b64, json as _json
_env = {"ok": True, "result": None, "stdout": "", "stderr": "", "traceback": "", "truncated": False}
try:
    import os as _os
    import maya.cmds as _cmds
    _env["result"] = {
        "product": _cmds.about(product=True),
        "version": _cmds.about(version=True),
        "apiVersion": _cmds.about(apiVersion=True),
        "scene": _cmds.file(q=True, sceneName=True) or "",
        "pid": _os.getpid(),
    }
except BaseException:
    import traceback as _tb
    _env["ok"] = False
    _env["traceback"] = _tb.format_exc()
_MAYA_CLI_OUT = "${SENTINEL}:" + _b64.b64encode(_json.dumps(_env, default=str).encode("utf-8")).decode("ascii")
`.trim();

export function buildExecCommand(tempFilePath: string): string {
  return melWrap(execBootstrap(tempFilePath));
}

export function buildPingCommand(): string {
  return melWrap(PING_BOOTSTRAP);
}

/**
 * Scan accumulated reply text for the sentinel envelope. Tries every match:
 * sentinel-looking noise earlier in the stream must not mask the real one.
 */
export function scanReply(text: string): Envelope | null {
  SENTINEL_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = SENTINEL_RE.exec(text)) !== null) {
    if (!m[1]) continue;
    const env = decodeEnvelope(m[1]);
    if (env) return env;
  }
  return null;
}

function decodeEnvelope(b64: string): Envelope | null {
  let decoded: string;
  try {
    decoded = Buffer.from(b64, "base64").toString("utf-8");
  } catch {
    return null;
  }
  try {
    const env = JSON.parse(decoded) as Envelope;
    if (typeof env !== "object" || env === null || typeof env.ok !== "boolean") return null;
    return {
      ok: env.ok,
      result: env.result ?? null,
      stdout: env.stdout ?? "",
      stderr: env.stderr ?? "",
      traceback: env.traceback ?? "",
      truncated: env.truncated ?? false,
    };
  } catch {
    return null;
  }
}

/**
 * Strict error-marker check for sentinel-less reply text. Unlike
 * classifyErrorReply (which treats any non-empty reply as an error once the
 * deadline logic has given up), this matches only known Maya error shapes —
 * safe to use while data is still arriving.
 */
export function isErrorReplyText(text: string): boolean {
  const cleaned = text.replace(/\0/g, "");
  return (
    /\/\/\s*Error/i.test(cleaned) ||
    /Traceback \(most recent call last\)/.test(cleaned) ||
    /NameError: name ['"]python['"]/.test(cleaned)
  );
}

export interface ErrorReplyClassification {
  isError: boolean;
  hint?: string;
}

/** Classify a sentinel-less reply that arrived before the deadline. */
export function classifyErrorReply(text: string): ErrorReplyClassification {
  const cleaned = text.replace(/\0/g, "");
  if (/NameError: name ['"]python['"]/.test(cleaned)) {
    return {
      isError: true,
      hint:
        "This looks like a python-sourceType commandPort (MEL's python() is not defined there).\n" +
        'Open a MEL port in Maya instead:  commandPort -name ":<port>";  or use --raw.',
    };
  }
  if (/\/\/\s*Error/i.test(cleaned) || /Traceback \(most recent call last\)/.test(cleaned)) {
    return { isError: true };
  }
  return { isError: cleaned.trim().length > 0 };
}
