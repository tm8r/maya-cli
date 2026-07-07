export const EXIT = {
  OK: 0,
  /** Execution failed inside Maya (exception, MEL error, ...) */
  EXEC_ERROR: 1,
  /** TCP connection could not be established (no listener) */
  CONN_REFUSED: 2,
  /** Connected but no (parseable) reply before the deadline */
  NO_REPLY: 3,
  USAGE: 4,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export class MayaCliError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCode,
    readonly guidance?: string,
  ) {
    super(message);
    this.name = "MayaCliError";
  }
}

export function connectionRefusedError(host: string, port: number): MayaCliError {
  return new MayaCliError(
    `No listener on ${host}:${port} (connection refused).`,
    EXIT.CONN_REFUSED,
    [
      "Likely causes:",
      "  - Maya is not running, or no commandPort is open on this port.",
      `    In Maya's Script Editor (MEL) run:  commandPort -name ":${port}";`,
      "  - The port number is wrong. Try:  maya-cli ports",
    ].join("\n"),
  );
}

export function noReplyError(host: string, port: number, timeoutMs: number): MayaCliError {
  return new MayaCliError(
    `Connected to ${host}:${port} but Maya did not respond within ${timeoutMs / 1000}s.`,
    EXIT.NO_REPLY,
    [
      "Likely causes:",
      "  - The commandPort listener is stale/dead. In Maya's Script Editor (MEL) run:",
      `      commandPort -cl -name ":${port}"; commandPort -name ":${port}";`,
      "  - The port was opened with -noreturn (replies are never sent).",
      "  - Maya is busy (rendering, modal dialog) or the code is long-running — try a larger --timeout.",
      "  - The port belongs to another application.",
    ].join("\n"),
  );
}

export function connectionResetError(host: string, port: number): MayaCliError {
  return new MayaCliError(
    `Maya closed the connection to ${host}:${port} before replying.`,
    EXIT.NO_REPLY,
    "Maya may have crashed while executing the code, or the listener is not a Maya commandPort.",
  );
}
