#!/usr/bin/env node
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/index.ts
var import_node_util = require("node:util");

// src/errors.ts
var EXIT = {
  OK: 0,
  /** Execution failed inside Maya (exception, MEL error, ...) */
  EXEC_ERROR: 1,
  /** TCP connection could not be established (no listener) */
  CONN_REFUSED: 2,
  /** Connected but no (parseable) reply before the deadline */
  NO_REPLY: 3,
  USAGE: 4
};
var MayaCliError = class extends Error {
  constructor(message, exitCode, guidance) {
    super(message);
    this.exitCode = exitCode;
    this.guidance = guidance;
    this.name = "MayaCliError";
  }
};
function connectionRefusedError(host, port) {
  return new MayaCliError(
    `No listener on ${host}:${port} (connection refused).`,
    EXIT.CONN_REFUSED,
    [
      "Likely causes:",
      "  - Maya is not running, or no commandPort is open on this port.",
      `    In Maya's Script Editor (MEL) run:  commandPort -name ":${port}";`,
      "  - The port number is wrong. Try:  maya-cli ports"
    ].join("\n")
  );
}
function noReplyError(host, port, timeoutMs) {
  return new MayaCliError(
    `Connected to ${host}:${port} but Maya did not respond within ${timeoutMs / 1e3}s.`,
    EXIT.NO_REPLY,
    [
      "Likely causes:",
      "  - The commandPort listener is stale/dead. In Maya's Script Editor (MEL) run:",
      `      commandPort -cl -name ":${port}"; commandPort -name ":${port}";`,
      "  - The port was opened with -noreturn (replies are never sent).",
      "  - Maya is busy (rendering, modal dialog) or the code is long-running \u2014 try a larger --timeout.",
      "  - The port belongs to another application."
    ].join("\n")
  );
}
function connectionResetError(host, port) {
  return new MayaCliError(
    `Maya closed the connection to ${host}:${port} before replying.`,
    EXIT.NO_REPLY,
    "Maya may have crashed while executing the code, or the listener is not a Maya commandPort."
  );
}

// src/commands/exec.ts
var fs = __toESM(require("node:fs"));
var os = __toESM(require("node:os"));
var path = __toESM(require("node:path"));
var crypto = __toESM(require("node:crypto"));

// src/client.ts
var net = __toESM(require("node:net"));
var SETTLE_MS = 300;
function request(command, opts) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const socket = new net.Socket();
    socket.setNoDelay(true);
    let buffered = "";
    let done = false;
    let replyTimer = null;
    let settleTimer = null;
    const cleanup = () => {
      if (replyTimer) clearTimeout(replyTimer);
      if (settleTimer) clearTimeout(settleTimer);
      socket.destroy();
    };
    const finish = (fn) => {
      if (done) return;
      done = true;
      cleanup();
      fn();
    };
    const fail = (err) => finish(() => reject(err));
    const succeed = () => finish(() => resolve({ text: buffered, elapsedMs: Date.now() - started }));
    socket.setTimeout(opts.connectTimeoutMs, () => {
      fail(
        new MayaCliError(
          `Timed out connecting to ${opts.host}:${opts.port} after ${opts.connectTimeoutMs}ms.`,
          EXIT.CONN_REFUSED
        )
      );
    });
    socket.on("error", (err) => {
      if (err.code === "ECONNREFUSED" || err.code === "ENOTFOUND" || err.code === "EHOSTUNREACH") {
        fail(connectionRefusedError(opts.host, opts.port));
      } else if (err.code === "ECONNRESET" || err.code === "EPIPE") {
        fail(connectionResetError(opts.host, opts.port));
      } else {
        fail(new MayaCliError(`Socket error: ${err.message}`, EXIT.NO_REPLY));
      }
    });
    socket.on("data", (chunk) => {
      buffered += chunk.toString("utf-8");
      if (opts.isComplete(buffered)) {
        succeed();
        return;
      }
      if (buffered.includes("\0") && (opts.shouldSettle?.(buffered) ?? true)) {
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(succeed, SETTLE_MS);
      }
    });
    socket.on("close", () => {
      if (done) return;
      if (buffered.length > 0) {
        succeed();
      } else {
        fail(connectionResetError(opts.host, opts.port));
      }
    });
    socket.connect(opts.port, opts.host, () => {
      socket.setTimeout(0);
      if (opts.replyTimeoutMs > 0) {
        replyTimer = setTimeout(() => {
          if (buffered.length > 0) {
            succeed();
          } else {
            fail(noReplyError(opts.host, opts.port, opts.replyTimeoutMs));
          }
        }, opts.replyTimeoutMs);
      }
      socket.write(command.endsWith("\n") ? command : command + "\n");
    });
  });
}

// src/protocol.ts
var SENTINEL = "MAYACLI1";
var SENTINEL_RE = /MAYACLI1:([A-Za-z0-9+/=]+)/g;
var OUTPUT_LIMIT = 1048576;
function melWrap(pythonSource) {
  const b64 = Buffer.from(pythonSource, "utf-8").toString("base64");
  return `python("exec(__import__('base64').b64decode('${b64}').decode('utf-8'), globals()) or _MAYA_CLI_OUT");`;
}
function execBootstrap(tempFilePath) {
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
var PING_BOOTSTRAP = `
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
function buildExecCommand(tempFilePath) {
  return melWrap(execBootstrap(tempFilePath));
}
function buildPingCommand() {
  return melWrap(PING_BOOTSTRAP);
}
function scanReply(text) {
  SENTINEL_RE.lastIndex = 0;
  let m;
  while ((m = SENTINEL_RE.exec(text)) !== null) {
    if (!m[1]) continue;
    const env = decodeEnvelope(m[1]);
    if (env) return env;
  }
  return null;
}
function decodeEnvelope(b64) {
  let decoded;
  try {
    decoded = Buffer.from(b64, "base64").toString("utf-8");
  } catch {
    return null;
  }
  try {
    const env = JSON.parse(decoded);
    if (typeof env !== "object" || env === null || typeof env.ok !== "boolean") return null;
    return {
      ok: env.ok,
      result: env.result ?? null,
      stdout: env.stdout ?? "",
      stderr: env.stderr ?? "",
      traceback: env.traceback ?? "",
      truncated: env.truncated ?? false
    };
  } catch {
    return null;
  }
}
function isErrorReplyText(text) {
  const cleaned = text.replace(/\0/g, "");
  return /\/\/\s*Error/i.test(cleaned) || /Traceback \(most recent call last\)/.test(cleaned) || /NameError: name ['"]python['"]/.test(cleaned);
}
function classifyErrorReply(text) {
  const cleaned = text.replace(/\0/g, "");
  if (/NameError: name ['"]python['"]/.test(cleaned)) {
    return {
      isError: true,
      hint: `This looks like a python-sourceType commandPort (MEL's python() is not defined there).
Open a MEL port in Maya instead:  commandPort -name ":<port>";  or use --raw.`
    };
  }
  if (/\/\/\s*Error/i.test(cleaned) || /Traceback \(most recent call last\)/.test(cleaned)) {
    return { isError: true };
  }
  return { isError: cleaned.trim().length > 0 };
}

// src/output.ts
function renderEnvelope(env, ctx) {
  if (ctx.json) {
    process.stdout.write(
      JSON.stringify({
        ok: env.ok,
        result: env.result,
        stdout: env.stdout,
        stderr: env.stderr,
        traceback: env.traceback,
        truncated: env.truncated,
        port: ctx.port,
        elapsedMs: ctx.elapsedMs
      }) + "\n"
    );
    return env.ok ? 0 : 1;
  }
  if (!ctx.quiet && env.stdout) {
    process.stdout.write(env.stdout.endsWith("\n") ? env.stdout : env.stdout + "\n");
  }
  if (env.stderr) {
    process.stderr.write(env.stderr.endsWith("\n") ? env.stderr : env.stderr + "\n");
  }
  if (env.traceback) {
    process.stderr.write(env.traceback.endsWith("\n") ? env.traceback : env.traceback + "\n");
  }
  if (env.truncated) {
    process.stderr.write("(output truncated by maya-cli)\n");
  }
  if (env.result !== null && env.result !== void 0) {
    const rendered = typeof env.result === "string" ? env.result : JSON.stringify(env.result, null, 2);
    process.stdout.write(ctx.quiet ? rendered + "\n" : `Result: ${rendered}
`);
  }
  return env.ok ? 0 : 1;
}

// src/commands/exec.ts
var CONNECT_TIMEOUT_MS = 5e3;
async function runExec(opts) {
  if (opts.raw) {
    return runRaw(opts);
  }
  const tempPath = path.join(
    os.tmpdir(),
    `maya-cli-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`
  );
  const payload = { code: opts.code, lang: opts.lang };
  fs.writeFileSync(tempPath, JSON.stringify(payload), { encoding: "utf-8" });
  const onSignal = () => {
    try {
      fs.unlinkSync(tempPath);
    } catch {
    }
    process.exit(130);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    const command = buildExecCommand(tempPath);
    const { text, elapsedMs } = await request(command, {
      host: opts.host,
      port: opts.port,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      replyTimeoutMs: opts.timeoutMs,
      isComplete: (t) => scanReply(t) !== null,
      shouldSettle: isErrorReplyText
    });
    const env = scanReply(text);
    if (env) {
      return renderEnvelope(env, {
        json: opts.json,
        quiet: opts.quiet,
        port: opts.port,
        elapsedMs
      });
    }
    const cls = classifyErrorReply(text);
    const raw = text.replace(/\0/g, "").trim();
    process.stderr.write(raw ? raw + "\n" : "Maya sent an empty reply.\n");
    if (cls.hint) process.stderr.write(cls.hint + "\n");
    return EXIT.EXEC_ERROR;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    try {
      fs.unlinkSync(tempPath);
    } catch {
    }
  }
}
var COMMAND_PORT_BUFFER_SIZE = 4096;
async function runRaw(opts) {
  const commandBytes = Buffer.byteLength(opts.code, "utf-8") + 1;
  if (commandBytes > COMMAND_PORT_BUFFER_SIZE) {
    process.stderr.write(
      `Warning: --raw sends the command inline; ${commandBytes} bytes exceeds the default commandPort -bufferSize (${COMMAND_PORT_BUFFER_SIZE}) and Maya may silently truncate it. Drop --raw to send via temp file.
`
    );
  }
  const { text } = await request(opts.code, {
    host: opts.host,
    port: opts.port,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    replyTimeoutMs: opts.timeoutMs,
    isComplete: () => false
    // rely on NUL + settle / timeout
  });
  const cleaned = text.replace(/\0/g, "");
  process.stdout.write(cleaned);
  if (!cleaned.endsWith("\n")) process.stdout.write("\n");
  return isErrorReplyText(text) ? EXIT.EXEC_ERROR : EXIT.OK;
}
function readCodeSource(positional, file) {
  if (file !== void 0 && positional !== void 0) {
    throw new MayaCliError("Pass code inline or via --file, not both.", EXIT.USAGE);
  }
  if (file !== void 0) {
    try {
      return fs.readFileSync(file, { encoding: "utf-8" });
    } catch (err) {
      throw new MayaCliError(
        `Cannot read --file ${file}: ${err.message}`,
        EXIT.USAGE
      );
    }
  }
  if (positional === "-" || positional === void 0 && !process.stdin.isTTY) {
    const data = fs.readFileSync(0, { encoding: "utf-8" });
    if (data.trim().length === 0) {
      throw new MayaCliError("No code received on stdin.", EXIT.USAGE);
    }
    return data;
  }
  if (positional === void 0) {
    throw new MayaCliError(
      "No code given. Pass it inline, via --file <path>, or on stdin.",
      EXIT.USAGE
    );
  }
  return positional;
}

// src/commands/ping.ts
var CONNECT_TIMEOUT_MS2 = 5e3;
function describeMaya(info) {
  return info.product.includes(info.version) ? info.product : `${info.product} ${info.version}`;
}
async function runPing(opts) {
  const { text, elapsedMs } = await request(buildPingCommand(), {
    host: opts.host,
    port: opts.port,
    connectTimeoutMs: CONNECT_TIMEOUT_MS2,
    replyTimeoutMs: opts.timeoutMs,
    isComplete: (t) => scanReply(t) !== null,
    shouldSettle: isErrorReplyText
  });
  const env = scanReply(text);
  if (!env || !env.ok || typeof env.result !== "object" || env.result === null) {
    const cls = classifyErrorReply(text);
    const raw = text.replace(/\0/g, "").trim();
    process.stderr.write(
      env?.traceback ? env.traceback : raw ? raw + "\n" : "Maya sent an unexpected reply.\n"
    );
    if (cls.hint) process.stderr.write(cls.hint + "\n");
    return EXIT.EXEC_ERROR;
  }
  const info = env.result;
  if (opts.json) {
    process.stdout.write(
      JSON.stringify({ ok: true, ...info, port: opts.port, elapsedMs }) + "\n"
    );
  } else {
    process.stdout.write(
      `${describeMaya(info)} (pid ${info.pid}) on port ${opts.port} \u2014 scene: ${info.scene || "(untitled)"} [${elapsedMs}ms]
`
    );
  }
  return EXIT.OK;
}

// src/commands/ports.ts
var CONNECT_TIMEOUT_MS3 = 1e3;
async function probe(host, port, timeoutMs) {
  let text;
  try {
    ({ text } = await request(buildPingCommand(), {
      host,
      port,
      connectTimeoutMs: CONNECT_TIMEOUT_MS3,
      replyTimeoutMs: timeoutMs,
      isComplete: (t) => scanReply(t) !== null,
      shouldSettle: isErrorReplyText
    }));
  } catch (err) {
    if (err instanceof MayaCliError) {
      if (err.exitCode === EXIT.CONN_REFUSED) return { port, status: "closed" };
      return { port, status: "unresponsive" };
    }
    throw err;
  }
  const env = scanReply(text);
  if (env?.ok && typeof env.result === "object" && env.result !== null) {
    return { port, status: "maya", info: env.result };
  }
  if (/NameError: name ['"]python['"]/.test(text)) {
    return { port, status: "python-commandport" };
  }
  return { port, status: "not-maya", reply: text.replace(/\0/g, "").trim().slice(0, 200) };
}
async function runPorts(opts) {
  const results = await Promise.all(
    opts.candidates.map((port) => probe(opts.host, port, opts.timeoutMs))
  );
  if (opts.json) {
    process.stdout.write(JSON.stringify(results) + "\n");
  } else {
    for (const r of results) {
      switch (r.status) {
        case "maya":
          process.stdout.write(
            `${r.port}	maya	${describeMaya(r.info)} (pid ${r.info.pid}) scene: ${r.info.scene || "(untitled)"}
`
          );
          break;
        case "python-commandport":
          process.stdout.write(
            `${r.port}	python-commandport	(python-sourceType port; maya-cli needs a MEL port)
`
          );
          break;
        case "unresponsive":
          process.stdout.write(`${r.port}	unresponsive	(open but no reply \u2014 stale listener?)
`);
          break;
        case "not-maya":
          process.stdout.write(`${r.port}	not-maya	${r.reply}
`);
          break;
        case "closed":
          process.stdout.write(`${r.port}	closed
`);
          break;
      }
    }
  }
  return results.some((r) => r.status === "maya") ? EXIT.OK : EXIT.CONN_REFUSED;
}

// src/version.ts
var VERSION = "0.1.1";

// src/index.ts
var DEFAULT_PORT = 50007;
var DEFAULT_PORT_CANDIDATES = [50007, 4434, 4435, 7001];
var USAGE = `maya-cli \u2014 execute MEL/Python in a running Autodesk Maya via commandPort

Usage:
  maya-cli exec [code] [options]     Execute code in Maya (inline, --file, or stdin)
  maya-cli ping [options]            Check the port and report Maya version/scene/pid
  maya-cli ports [options]           Probe candidate ports and classify them
  maya-cli --help | --version

exec options:
  -f, --file <path>      Read code from a file
  -l, --lang <lang>      mel | python (default: python)
  -p, --port <n>         commandPort number (default: $MAYA_CLI_PORT or ${DEFAULT_PORT})
      --host <host>      Host to connect to (default: 127.0.0.1)
  -t, --timeout <sec>    Reply timeout in seconds, 0 = wait forever (default: 30)
      --json             Print a single-line JSON envelope
      --raw              Send the text verbatim, print the raw reply (escape hatch)
  -q, --quiet            Suppress captured stdout; print only the result value

ping options:  -p/--port, --host, -t/--timeout (default 5), --json
ports options: --candidates <n,n,...> (default ${DEFAULT_PORT_CANDIDATES.join(",")}), --host,
               -t/--timeout per-port reply timeout (default 2), --json

Exit codes:
  0 success | 1 execution error inside Maya | 2 connection refused
  3 connected but no reply (stale listener, -noreturn, Maya busy) | 4 usage error

The target port must be a MEL-sourceType commandPort, opened in Maya with:
  commandPort -name ":${DEFAULT_PORT}";
`;
function parseOrUsage(args, config) {
  try {
    return (0, import_node_util.parseArgs)({ ...config, args, allowPositionals: true });
  } catch (err) {
    throw new MayaCliError(err.message, EXIT.USAGE, "Run maya-cli --help for usage.");
  }
}
function resolvePort(flag) {
  const raw = flag ?? process.env["MAYA_CLI_PORT"];
  if (raw === void 0) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new MayaCliError(`Invalid port: ${raw}`, EXIT.USAGE);
  }
  return port;
}
function resolveTimeoutMs(flag, defaultSec) {
  if (flag === void 0) return defaultSec * 1e3;
  const sec = Number(flag);
  if (!Number.isFinite(sec) || sec < 0) {
    throw new MayaCliError(`Invalid timeout: ${flag}`, EXIT.USAGE);
  }
  const ms = Math.round(sec * 1e3);
  return sec > 0 && ms === 0 ? 1 : ms;
}
var COMMON_OPTIONS = {
  port: { type: "string", short: "p" },
  host: { type: "string" },
  timeout: { type: "string", short: "t" },
  json: { type: "boolean" }
};
function commonOpts(values) {
  return {
    host: values.host ?? "127.0.0.1",
    port: resolvePort(values.port),
    json: values.json ?? false
  };
}
async function cmdExec(args) {
  const { values, positionals } = parseOrUsage(args, {
    options: {
      ...COMMON_OPTIONS,
      file: { type: "string", short: "f" },
      lang: { type: "string", short: "l" },
      raw: { type: "boolean" },
      quiet: { type: "boolean", short: "q" }
    }
  });
  const lang = values.lang ?? "python";
  if (lang !== "mel" && lang !== "python") {
    throw new MayaCliError(`--lang must be "mel" or "python", got "${lang}".`, EXIT.USAGE);
  }
  const code = readCodeSource(positionals[0], values.file);
  return runExec({
    code,
    lang,
    ...commonOpts(values),
    timeoutMs: resolveTimeoutMs(values.timeout, 30),
    raw: values.raw ?? false,
    quiet: values.quiet ?? false
  });
}
async function cmdPing(args) {
  const { values } = parseOrUsage(args, { options: COMMON_OPTIONS });
  return runPing({
    ...commonOpts(values),
    timeoutMs: resolveTimeoutMs(values.timeout, 5)
  });
}
async function cmdPorts(args) {
  const { values } = parseOrUsage(args, {
    options: {
      ...COMMON_OPTIONS,
      candidates: { type: "string" }
    }
  });
  let candidates = DEFAULT_PORT_CANDIDATES;
  if (values.candidates !== void 0) {
    candidates = values.candidates.split(",").map((s) => {
      const n = Number(s.trim());
      if (!Number.isInteger(n) || n < 1 || n > 65535) {
        throw new MayaCliError(`Invalid port in --candidates: ${s}`, EXIT.USAGE);
      }
      return n;
    });
  }
  const common = commonOpts(values);
  return runPorts({
    host: common.host,
    candidates,
    timeoutMs: resolveTimeoutMs(values.timeout, 2),
    json: common.json
  });
}
async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (command === void 0 || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return command === void 0 ? EXIT.USAGE : EXIT.OK;
  }
  if (command === "--version" || command === "-v") {
    process.stdout.write(VERSION + "\n");
    return EXIT.OK;
  }
  const rest = argv.slice(1);
  switch (command) {
    case "exec":
      return cmdExec(rest);
    case "ping":
      return cmdPing(rest);
    case "ports":
      return cmdPorts(rest);
    default:
      throw new MayaCliError(`Unknown command: ${command}`, EXIT.USAGE, USAGE);
  }
}
main().then((code) => {
  process.exitCode = code;
}).catch((err) => {
  if (err instanceof MayaCliError) {
    process.stderr.write(`maya-cli: ${err.message}
`);
    if (err.guidance) process.stderr.write(err.guidance + "\n");
    process.exitCode = err.exitCode;
  } else {
    process.stderr.write(`maya-cli: unexpected error: ${err.stack ?? err}
`);
    process.exitCode = EXIT.EXEC_ERROR;
  }
});
