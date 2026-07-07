import type { Envelope } from "./protocol";

export interface RenderContext {
  json: boolean;
  quiet: boolean;
  port: number;
  elapsedMs: number;
}

/** Render an envelope; returns the process exit code (0 or 1). */
export function renderEnvelope(env: Envelope, ctx: RenderContext): number {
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
        elapsedMs: ctx.elapsedMs,
      }) + "\n",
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
  if (env.result !== null && env.result !== undefined) {
    const rendered =
      typeof env.result === "string" ? env.result : JSON.stringify(env.result, null, 2);
    process.stdout.write(ctx.quiet ? rendered + "\n" : `Result: ${rendered}\n`);
  }
  return env.ok ? 0 : 1;
}
