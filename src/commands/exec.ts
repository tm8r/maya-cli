import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { request } from "../client";
import { EXIT, MayaCliError } from "../errors";
import {
  buildExecCommand,
  classifyErrorReply,
  isErrorReplyText,
  scanReply,
  type ExecPayload,
  type Lang,
} from "../protocol";
import { renderEnvelope } from "../output";

export interface ExecOptions {
  code: string;
  lang: Lang;
  host: string;
  port: number;
  timeoutMs: number; // 0 = infinite
  json: boolean;
  raw: boolean;
  quiet: boolean;
}

const CONNECT_TIMEOUT_MS = 5000;

export async function runExec(opts: ExecOptions): Promise<number> {
  if (opts.raw) {
    return runRaw(opts);
  }

  const tempPath = path.join(
    os.tmpdir(),
    `maya-cli-${process.pid}-${crypto.randomBytes(6).toString("hex")}.json`,
  );
  const payload: ExecPayload = { code: opts.code, lang: opts.lang };
  fs.writeFileSync(tempPath, JSON.stringify(payload), { encoding: "utf-8" });

  // Ctrl+C during a long/infinite wait would skip the `finally` below.
  const onSignal = () => {
    try {
      fs.unlinkSync(tempPath);
    } catch {
      /* best effort */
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
      shouldSettle: isErrorReplyText,
    });

    const env = scanReply(text);
    if (env) {
      return renderEnvelope(env, {
        json: opts.json,
        quiet: opts.quiet,
        port: opts.port,
        elapsedMs,
      });
    }

    // Reply arrived but without our envelope: MEL-level error, wrong port type, ...
    const cls = classifyErrorReply(text);
    const raw = text.replace(/\0/g, "").trim();
    process.stderr.write(raw ? raw + "\n" : "Maya sent an empty reply.\n");
    if (cls.hint) process.stderr.write(cls.hint + "\n");
    return EXIT.EXEC_ERROR;
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
    // Maya deletes the file in its bootstrap `finally`; this covers the cases
    // where Maya never ran it (timeout, dead listener, connect failure).
    try {
      fs.unlinkSync(tempPath);
    } catch {
      /* already deleted by Maya, or never created */
    }
  }
}

/** Default commandPort -bufferSize; larger inline commands are silently truncated. */
const COMMAND_PORT_BUFFER_SIZE = 4096;

async function runRaw(opts: ExecOptions): Promise<number> {
  // Raw mode is the escape hatch that bypasses the temp-file transport, so it
  // inherits the commandPort truncation hazard — warn instead of failing.
  const commandBytes = Buffer.byteLength(opts.code, "utf-8") + 1; // +1 for "\n"
  if (commandBytes > COMMAND_PORT_BUFFER_SIZE) {
    process.stderr.write(
      `Warning: --raw sends the command inline; ${commandBytes} bytes exceeds the default ` +
        `commandPort -bufferSize (${COMMAND_PORT_BUFFER_SIZE}) and Maya may silently truncate it. ` +
        "Drop --raw to send via temp file.\n",
    );
  }
  const { text } = await request(opts.code, {
    host: opts.host,
    port: opts.port,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    replyTimeoutMs: opts.timeoutMs,
    isComplete: () => false, // rely on NUL + settle / timeout
  });
  const cleaned = text.replace(/\0/g, "");
  process.stdout.write(cleaned);
  if (!cleaned.endsWith("\n")) process.stdout.write("\n");
  return isErrorReplyText(text) ? EXIT.EXEC_ERROR : EXIT.OK;
}

export function readCodeSource(positional: string | undefined, file: string | undefined): string {
  if (file !== undefined && positional !== undefined) {
    throw new MayaCliError("Pass code inline or via --file, not both.", EXIT.USAGE);
  }
  if (file !== undefined) {
    try {
      return fs.readFileSync(file, { encoding: "utf-8" });
    } catch (err) {
      throw new MayaCliError(
        `Cannot read --file ${file}: ${(err as NodeJS.ErrnoException).message}`,
        EXIT.USAGE,
      );
    }
  }
  if (positional === "-" || (positional === undefined && !process.stdin.isTTY)) {
    const data = fs.readFileSync(0, { encoding: "utf-8" }); // fd 0 = stdin
    if (data.trim().length === 0) {
      throw new MayaCliError("No code received on stdin.", EXIT.USAGE);
    }
    return data;
  }
  if (positional === undefined) {
    throw new MayaCliError(
      "No code given. Pass it inline, via --file <path>, or on stdin.",
      EXIT.USAGE,
    );
  }
  return positional;
}
