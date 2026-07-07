import { request } from "../client";
import { EXIT, MayaCliError } from "../errors";
import { buildPingCommand, isErrorReplyText, scanReply } from "../protocol";
import { describeMaya, type PingInfo } from "./ping";

export interface PortsOptions {
  host: string;
  candidates: number[];
  timeoutMs: number;
  json: boolean;
}

export type PortStatus =
  | { port: number; status: "closed" }
  | { port: number; status: "unresponsive" }
  | { port: number; status: "python-commandport" }
  | { port: number; status: "not-maya"; reply: string }
  | { port: number; status: "maya"; info: PingInfo };

const CONNECT_TIMEOUT_MS = 1000;

export async function probe(host: string, port: number, timeoutMs: number): Promise<PortStatus> {
  let text: string;
  try {
    ({ text } = await request(buildPingCommand(), {
      host,
      port,
      connectTimeoutMs: CONNECT_TIMEOUT_MS,
      replyTimeoutMs: timeoutMs,
      isComplete: (t) => scanReply(t) !== null,
      shouldSettle: isErrorReplyText,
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
    return { port, status: "maya", info: env.result as unknown as PingInfo };
  }
  if (/NameError: name ['"]python['"]/.test(text)) {
    return { port, status: "python-commandport" };
  }
  return { port, status: "not-maya", reply: text.replace(/\0/g, "").trim().slice(0, 200) };
}

export async function runPorts(opts: PortsOptions): Promise<number> {
  const results = await Promise.all(
    opts.candidates.map((port) => probe(opts.host, port, opts.timeoutMs)),
  );

  if (opts.json) {
    process.stdout.write(JSON.stringify(results) + "\n");
  } else {
    for (const r of results) {
      switch (r.status) {
        case "maya":
          process.stdout.write(
            `${r.port}\tmaya\t${describeMaya(r.info)} (pid ${r.info.pid}) ` +
              `scene: ${r.info.scene || "(untitled)"}\n`,
          );
          break;
        case "python-commandport":
          process.stdout.write(
            `${r.port}\tpython-commandport\t(python-sourceType port; maya-cli needs a MEL port)\n`,
          );
          break;
        case "unresponsive":
          process.stdout.write(`${r.port}\tunresponsive\t(open but no reply — stale listener?)\n`);
          break;
        case "not-maya":
          process.stdout.write(`${r.port}\tnot-maya\t${r.reply}\n`);
          break;
        case "closed":
          process.stdout.write(`${r.port}\tclosed\n`);
          break;
      }
    }
  }
  return results.some((r) => r.status === "maya") ? EXIT.OK : EXIT.CONN_REFUSED;
}
