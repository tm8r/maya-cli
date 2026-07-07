import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { EXIT, MayaCliError } from "../src/errors";
import { VERSION } from "../src/version";
import { readCodeSource } from "../src/commands/exec";
import { sentinelReply, startFakeMaya } from "./fake-maya";

const HOST = "127.0.0.1";
// Compiled entry point (build/src/index.js) — spawning it exercises the real
// CLI surface without patching process.stdout, which would corrupt the
// node:test reporter stream.
const CLI = path.join(__dirname, "..", "src", "index.js");

function runCli(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { encoding: "utf-8" }, (err, stdout, stderr) => {
      const code = err ? ((err as NodeJS.ErrnoException & { code?: number }).code ?? 1) : 0;
      resolve({ code: typeof code === "number" ? code : 1, stdout, stderr });
    });
  });
}

test("VERSION stays in sync with package.json", () => {
  const pkgPath = path.join(__dirname, "..", "..", "package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as { version: string };
  assert.equal(VERSION, pkg.version);
});

test("readCodeSource reports a missing --file as a usage error, not a crash", () => {
  assert.throws(
    () => readCodeSource(undefined, "Z:\\definitely\\missing\\script.py"),
    (err: unknown) => {
      assert.ok(err instanceof MayaCliError);
      assert.equal(err.exitCode, EXIT.USAGE);
      assert.ok(err.message.includes("Cannot read --file"));
      return true;
    },
  );
});

test("exec end-to-end: temp file transport, envelope render, cleanup", async () => {
  const env = { ok: true, result: "2", stdout: "hi\n", stderr: "", traceback: "", truncated: false };
  const fake = await startFakeMaya({ kind: "reply", chunks: [sentinelReply(env)] });
  try {
    const { code, stdout } = await runCli(["exec", "-p", String(fake.port), "-t", "5", "1+1"]);
    assert.equal(code, EXIT.OK);
    assert.ok(stdout.includes("hi"));
    assert.ok(stdout.includes("Result: 2"));

    // The wire command must be the MEL wrapper, never inline user code.
    const received = fake.received();
    assert.ok(received.startsWith('python("'));
    assert.ok(!received.includes("1+1"));

    // The temp file embedded in the bootstrap must be gone (CLI-side cleanup).
    const b64 = /b64decode\('([A-Za-z0-9+/=]+)'\)/.exec(received)?.[1];
    assert.ok(b64);
    const source = Buffer.from(b64, "base64").toString("utf-8");
    const tempPath = JSON.parse(/^_p = (".*")$/m.exec(source)![1]!) as string;
    assert.ok(!fs.existsSync(tempPath), "temp file should be deleted after the request");
  } finally {
    await fake.close();
  }
});

test("exec end-to-end: Maya-side error envelope maps to exit 1", async () => {
  const env = {
    ok: false,
    result: null,
    stdout: "",
    stderr: "",
    traceback: "Traceback (most recent call last):\nZeroDivisionError: division by zero\n",
    truncated: false,
  };
  const fake = await startFakeMaya({ kind: "reply", chunks: [sentinelReply(env)] });
  try {
    const { code, stderr } = await runCli(["exec", "-p", String(fake.port), "-t", "5", "1/0"]);
    assert.equal(code, EXIT.EXEC_ERROR);
    assert.ok(stderr.includes("ZeroDivisionError"));
  } finally {
    await fake.close();
  }
});

test("exec --raw returns exit 1 when the raw reply is a MEL error", async () => {
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: ['// Error: line 1: Cannot find procedure "bogus". //\n\0'],
  });
  try {
    const { code, stdout } = await runCli([
      "exec",
      "--raw",
      "--lang",
      "mel",
      "-p",
      String(fake.port),
      "-t",
      "5",
      "bogus;",
    ]);
    assert.equal(code, EXIT.EXEC_ERROR);
    assert.ok(stdout.includes("// Error"));
  } finally {
    await fake.close();
  }
});

test("exec --raw returns exit 0 for a normal raw reply", async () => {
  const fake = await startFakeMaya({ kind: "reply", chunks: ["2025\n\0"] });
  try {
    const { code, stdout } = await runCli([
      "exec",
      "--raw",
      "--lang",
      "mel",
      "-p",
      String(fake.port),
      "-t",
      "5",
      "about -version;",
    ]);
    assert.equal(code, EXIT.OK);
    assert.ok(stdout.includes("2025"));
  } finally {
    await fake.close();
  }
});

test("missing --file exits 4 with a clean message via the real CLI", async () => {
  const { code, stderr } = await runCli(["exec", "--file", "Z:\\missing\\nope.py"]);
  assert.equal(code, EXIT.USAGE);
  assert.ok(stderr.includes("Cannot read --file"));
  assert.ok(!stderr.includes("unexpected error"));
});
