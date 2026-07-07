import * as net from "node:net";
import {
  EXIT,
  MayaCliError,
  connectionRefusedError,
  connectionResetError,
  noReplyError,
} from "./errors";

export interface RequestOptions {
  host: string;
  port: number;
  /** Milliseconds to wait for the TCP connection. */
  connectTimeoutMs: number;
  /** Milliseconds to wait for a reply after sending. 0 = wait forever. */
  replyTimeoutMs: number;
  /**
   * Returns true once the accumulated reply text is complete (e.g. the
   * sentinel was found). When it returns true the request resolves
   * immediately.
   */
  isComplete: (text: string) => boolean;
  /**
   * Guard for the early "settle" path. A NUL-terminated message without the
   * sentinel normally resolves after SETTLE_MS — but a warning/echo message
   * can arrive mid-execution, long before the real reply. When provided, the
   * settle timer only arms while this returns true (e.g. the buffer contains
   * a known error marker). Otherwise the request waits for isComplete or the
   * reply timeout. Omit to settle on any NUL (raw mode).
   */
  shouldSettle?: (text: string) => boolean;
}

export interface RequestResult {
  text: string;
  elapsedMs: number;
}

/**
 * Maya terminates each reply message with a NUL byte, but one command can
 * produce several messages (echo, warnings) before the result. After a NUL
 * arrives without `isComplete` matching, wait this long for more chunks
 * before giving up and returning what we have (error-reply path).
 */
const SETTLE_MS = 300;

export function request(command: string, opts: RequestOptions): Promise<RequestResult> {
  const started = Date.now();
  return new Promise<RequestResult>((resolve, reject) => {
    const socket = new net.Socket();
    socket.setNoDelay(true);

    let buffered = "";
    let done = false;
    let replyTimer: NodeJS.Timeout | null = null;
    let settleTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (replyTimer) clearTimeout(replyTimer);
      if (settleTimer) clearTimeout(settleTimer);
      socket.destroy();
    };
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      cleanup();
      fn();
    };
    const fail = (err: MayaCliError) => finish(() => reject(err));
    const succeed = () =>
      finish(() => resolve({ text: buffered, elapsedMs: Date.now() - started }));

    socket.setTimeout(opts.connectTimeoutMs, () => {
      // Fires only while connecting; disabled after connect below.
      fail(
        new MayaCliError(
          `Timed out connecting to ${opts.host}:${opts.port} after ${opts.connectTimeoutMs}ms.`,
          EXIT.CONN_REFUSED,
        ),
      );
    });

    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ECONNREFUSED" || err.code === "ENOTFOUND" || err.code === "EHOSTUNREACH") {
        fail(connectionRefusedError(opts.host, opts.port));
      } else if (err.code === "ECONNRESET" || err.code === "EPIPE") {
        fail(connectionResetError(opts.host, opts.port));
      } else {
        fail(new MayaCliError(`Socket error: ${err.message}`, EXIT.NO_REPLY));
      }
    });

    socket.on("data", (chunk: Buffer) => {
      buffered += chunk.toString("utf-8");
      if (opts.isComplete(buffered)) {
        succeed();
        return;
      }
      if (buffered.includes("\0") && (opts.shouldSettle?.(buffered) ?? true)) {
        // Got at least one complete Maya message but not the sentinel —
        // probably an error reply. Give trailing chunks a moment to arrive.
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
      socket.setTimeout(0); // connect succeeded; disable the connect timer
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
