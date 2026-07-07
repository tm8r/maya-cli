import { parseArgs, type ParseArgsConfig } from "node:util";
import { EXIT, MayaCliError } from "./errors";
import { readCodeSource, runExec } from "./commands/exec";
import { runPing } from "./commands/ping";
import { runPorts } from "./commands/ports";
import type { Lang } from "./protocol";
import { VERSION } from "./version";

const DEFAULT_PORT = 50007;
const DEFAULT_PORT_CANDIDATES = [50007, 4434, 4435, 7001];

const USAGE = `maya-cli — execute MEL/Python in a running Autodesk Maya via commandPort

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

interface CommonOpts {
  host: string;
  port: number;
  json: boolean;
}

function parseOrUsage<T extends ParseArgsConfig>(args: string[], config: T) {
  try {
    return parseArgs({ ...config, args, allowPositionals: true });
  } catch (err) {
    throw new MayaCliError((err as Error).message, EXIT.USAGE, "Run maya-cli --help for usage.");
  }
}

function resolvePort(flag: string | undefined): number {
  const raw = flag ?? process.env["MAYA_CLI_PORT"];
  if (raw === undefined) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new MayaCliError(`Invalid port: ${raw}`, EXIT.USAGE);
  }
  return port;
}

function resolveTimeoutMs(flag: string | undefined, defaultSec: number): number {
  if (flag === undefined) return defaultSec * 1000;
  const sec = Number(flag);
  if (!Number.isFinite(sec) || sec < 0) {
    throw new MayaCliError(`Invalid timeout: ${flag}`, EXIT.USAGE);
  }
  const ms = Math.round(sec * 1000);
  // Only an explicit 0 means "wait forever" — a tiny positive value must not
  // round down into the infinite-wait sentinel.
  return sec > 0 && ms === 0 ? 1 : ms;
}

const COMMON_OPTIONS = {
  port: { type: "string", short: "p" },
  host: { type: "string" },
  timeout: { type: "string", short: "t" },
  json: { type: "boolean" },
} as const;

function commonOpts(values: {
  port?: string;
  host?: string;
  json?: boolean;
}): CommonOpts {
  return {
    host: values.host ?? "127.0.0.1",
    port: resolvePort(values.port),
    json: values.json ?? false,
  };
}

async function cmdExec(args: string[]): Promise<number> {
  const { values, positionals } = parseOrUsage(args, {
    options: {
      ...COMMON_OPTIONS,
      file: { type: "string", short: "f" },
      lang: { type: "string", short: "l" },
      raw: { type: "boolean" },
      quiet: { type: "boolean", short: "q" },
    },
  });
  const lang = (values.lang ?? "python") as string;
  if (lang !== "mel" && lang !== "python") {
    throw new MayaCliError(`--lang must be "mel" or "python", got "${lang}".`, EXIT.USAGE);
  }
  const code = readCodeSource(positionals[0], values.file);
  return runExec({
    code,
    lang: lang as Lang,
    ...commonOpts(values),
    timeoutMs: resolveTimeoutMs(values.timeout, 30),
    raw: values.raw ?? false,
    quiet: values.quiet ?? false,
  });
}

async function cmdPing(args: string[]): Promise<number> {
  const { values } = parseOrUsage(args, { options: COMMON_OPTIONS });
  return runPing({
    ...commonOpts(values),
    timeoutMs: resolveTimeoutMs(values.timeout, 5),
  });
}

async function cmdPorts(args: string[]): Promise<number> {
  const { values } = parseOrUsage(args, {
    options: {
      ...COMMON_OPTIONS,
      candidates: { type: "string" },
    },
  });
  let candidates = DEFAULT_PORT_CANDIDATES;
  if (values.candidates !== undefined) {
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
    json: common.json,
  });
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const command = argv[0];

  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    process.stdout.write(USAGE);
    return command === undefined ? EXIT.USAGE : EXIT.OK;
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

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err: unknown) => {
    if (err instanceof MayaCliError) {
      process.stderr.write(`maya-cli: ${err.message}\n`);
      if (err.guidance) process.stderr.write(err.guidance + "\n");
      process.exitCode = err.exitCode;
    } else {
      // Not a usage problem — report as a generic failure, distinguishable
      // from Maya-side errors by the "unexpected error" prefix.
      process.stderr.write(`maya-cli: unexpected error: ${(err as Error).stack ?? err}\n`);
      process.exitCode = EXIT.EXEC_ERROR;
    }
  });
