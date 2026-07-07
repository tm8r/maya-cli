import { request } from "../client";
import { EXIT } from "../errors";
import { buildPingCommand, classifyErrorReply, isErrorReplyText, scanReply } from "../protocol";

export interface PingOptions {
  host: string;
  port: number;
  timeoutMs: number;
  json: boolean;
}

const CONNECT_TIMEOUT_MS = 5000;

export interface PingInfo {
  product: string;
  version: string;
  apiVersion: number;
  scene: string;
  pid: number;
}

/** "Maya 2025" + version "2025" → "Maya 2025" (avoid repeating the version). */
export function describeMaya(info: PingInfo): string {
  return info.product.includes(info.version) ? info.product : `${info.product} ${info.version}`;
}

export async function runPing(opts: PingOptions): Promise<number> {
  const { text, elapsedMs } = await request(buildPingCommand(), {
    host: opts.host,
    port: opts.port,
    connectTimeoutMs: CONNECT_TIMEOUT_MS,
    replyTimeoutMs: opts.timeoutMs,
    isComplete: (t) => scanReply(t) !== null,
    shouldSettle: isErrorReplyText,
  });

  const env = scanReply(text);
  if (!env || !env.ok || typeof env.result !== "object" || env.result === null) {
    const cls = classifyErrorReply(text);
    const raw = text.replace(/\0/g, "").trim();
    process.stderr.write(
      env?.traceback ? env.traceback : raw ? raw + "\n" : "Maya sent an unexpected reply.\n",
    );
    if (cls.hint) process.stderr.write(cls.hint + "\n");
    return EXIT.EXEC_ERROR;
  }

  const info = env.result as unknown as PingInfo;
  if (opts.json) {
    process.stdout.write(
      JSON.stringify({ ok: true, ...info, port: opts.port, elapsedMs }) + "\n",
    );
  } else {
    process.stdout.write(
      `${describeMaya(info)} (pid ${info.pid}) on port ${opts.port} — ` +
        `scene: ${info.scene || "(untitled)"} [${elapsedMs}ms]\n`,
    );
  }
  return EXIT.OK;
}
