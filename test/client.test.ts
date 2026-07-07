import { test } from "node:test";
import * as assert from "node:assert/strict";
import { request } from "../src/client";
import { EXIT, MayaCliError } from "../src/errors";
import { isErrorReplyText, scanReply } from "../src/protocol";
import { sentinelReply, startFakeMaya } from "./fake-maya";

const HOST = "127.0.0.1";

test("connection refused maps to exit 2 with guidance", async () => {
  // Grab a free port, then close it so nothing listens there.
  const fake = await startFakeMaya({ kind: "silent" });
  const freePort = fake.port;
  await fake.close();

  await assert.rejects(
    request("ping", {
      host: HOST,
      port: freePort,
      connectTimeoutMs: 2000,
      replyTimeoutMs: 2000,
      isComplete: () => false,
    }),
    (err: unknown) => {
      assert.ok(err instanceof MayaCliError);
      assert.equal(err.exitCode, EXIT.CONN_REFUSED);
      assert.ok(err.guidance?.includes("commandPort"));
      return true;
    },
  );
});

test("connected-but-silent listener maps to exit 3 with recovery guidance", async () => {
  const fake = await startFakeMaya({ kind: "silent" });
  try {
    await assert.rejects(
      request("about -version;", {
        host: HOST,
        port: fake.port,
        connectTimeoutMs: 2000,
        replyTimeoutMs: 500,
        isComplete: (t) => scanReply(t) !== null,
      }),
      (err: unknown) => {
        assert.ok(err instanceof MayaCliError);
        assert.equal(err.exitCode, EXIT.NO_REPLY);
        assert.ok(err.guidance?.includes("commandPort -cl"));
        return true;
      },
    );
  } finally {
    await fake.close();
  }
});

test("sentinel reply split across three TCP chunks parses correctly", async () => {
  const env = { ok: true, result: "42", stdout: "out\n", stderr: "", traceback: "", truncated: false };
  const whole = sentinelReply(env);
  const third = Math.floor(whole.length / 3);
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: [whole.slice(0, third), whole.slice(third, 2 * third), whole.slice(2 * third)],
    delayMs: 30,
  });
  try {
    const { text } = await request("cmd", {
      host: HOST,
      port: fake.port,
      connectTimeoutMs: 2000,
      replyTimeoutMs: 5000,
      isComplete: (t) => scanReply(t) !== null,
    });
    assert.deepEqual(scanReply(text), env);
    assert.ok(fake.received().endsWith("\n"), "command should be newline-terminated");
  } finally {
    await fake.close();
  }
});

test("echo noise before the sentinel does not break parsing", async () => {
  const env = { ok: true, result: null, stdout: "", stderr: "", traceback: "", truncated: false };
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: ['python("...");\n\0', "// Warning: chatter //\n\0", sentinelReply(env)],
    delayMs: 20,
  });
  try {
    const { text } = await request("cmd", {
      host: HOST,
      port: fake.port,
      connectTimeoutMs: 2000,
      replyTimeoutMs: 5000,
      isComplete: (t) => scanReply(t) !== null,
    });
    assert.deepEqual(scanReply(text), env);
  } finally {
    await fake.close();
  }
});

test("error reply without sentinel resolves after settle instead of hanging", async () => {
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: ["// Error: Cannot find procedure //\n\0"],
  });
  try {
    const { text } = await request("bogus;", {
      host: HOST,
      port: fake.port,
      connectTimeoutMs: 2000,
      replyTimeoutMs: 10000, // must NOT wait this long
      isComplete: (t) => scanReply(t) !== null,
    });
    assert.ok(text.includes("// Error"));
    assert.equal(scanReply(text), null);
  } finally {
    await fake.close();
  }
});

test("warning message followed by a slow sentinel still parses (settle guard)", async () => {
  // A NUL-terminated warning arrives first, then Maya keeps executing for
  // longer than the settle window (300ms) before the real envelope. Without
  // the shouldSettle guard the request would resolve early with no sentinel.
  const env = { ok: true, result: "1", stdout: "", stderr: "", traceback: "", truncated: false };
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: ["// Warning: something benign //\n\0", sentinelReply(env)],
    delayMs: 350, // warning at 350ms, sentinel at 700ms — gap > SETTLE_MS
  });
  try {
    const { text } = await request("cmd", {
      host: HOST,
      port: fake.port,
      connectTimeoutMs: 2000,
      replyTimeoutMs: 5000,
      isComplete: (t) => scanReply(t) !== null,
      shouldSettle: isErrorReplyText,
    });
    assert.deepEqual(scanReply(text), env);
  } finally {
    await fake.close();
  }
});

test("error reply still settles quickly with the settle guard active", async () => {
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: ["// Error: Cannot find procedure //\n\0"],
  });
  try {
    const started = Date.now();
    const { text } = await request("bogus;", {
      host: HOST,
      port: fake.port,
      connectTimeoutMs: 2000,
      replyTimeoutMs: 10000, // must NOT wait this long
      isComplete: (t) => scanReply(t) !== null,
      shouldSettle: isErrorReplyText,
    });
    assert.ok(text.includes("// Error"));
    assert.ok(Date.now() - started < 5000, "should settle well before the reply timeout");
  } finally {
    await fake.close();
  }
});

test("connection reset mid-request maps to exit 3", async () => {
  const fake = await startFakeMaya({ kind: "reset" });
  try {
    await assert.rejects(
      request("cmd", {
        host: HOST,
        port: fake.port,
        connectTimeoutMs: 2000,
        replyTimeoutMs: 5000,
        isComplete: () => false,
      }),
      (err: unknown) => {
        assert.ok(err instanceof MayaCliError);
        assert.equal(err.exitCode, EXIT.NO_REPLY);
        return true;
      },
    );
  } finally {
    await fake.close();
  }
});
