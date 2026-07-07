import * as net from "node:net";

export type FakeBehavior =
  /** Accept the connection but never read/reply (stale-listener simulation). */
  | { kind: "silent" }
  /** Reply with the given chunks (Buffers or strings), with a delay between each. */
  | { kind: "reply"; chunks: (string | Buffer)[]; delayMs?: number }
  /** Close the connection immediately after receiving data. */
  | { kind: "reset" };

export interface FakeMaya {
  port: number;
  received: () => string;
  close: () => Promise<void>;
}

/** Minimal stand-in for a Maya commandPort with scriptable reply behavior. */
export function startFakeMaya(behavior: FakeBehavior): Promise<FakeMaya> {
  let received = "";
  const server = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      received += chunk.toString("utf-8");
      if (behavior.kind === "reset") {
        socket.destroy();
        return;
      }
      if (behavior.kind === "reply") {
        const delay = behavior.delayMs ?? 10;
        behavior.chunks.forEach((c, i) => {
          setTimeout(() => {
            if (!socket.destroyed) socket.write(c);
          }, delay * (i + 1));
        });
      }
      // kind === "silent": swallow the data, never reply.
    });
    socket.on("error", () => {
      /* client may destroy abruptly; ignore */
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as net.AddressInfo;
      resolve({
        port: address.port,
        received: () => received,
        close: () =>
          new Promise<void>((res) => {
            server.close(() => res());
          }),
      });
    });
  });
}

/** Build a valid sentinel reply string the way Maya's bootstrap would. */
export function sentinelReply(envelope: object): string {
  const b64 = Buffer.from(JSON.stringify(envelope), "utf-8").toString("base64");
  return `MAYACLI1:${b64}\n\0`;
}
