import { test } from "node:test";
import * as assert from "node:assert/strict";
import { probe } from "../src/commands/ports";
import { sentinelReply, startFakeMaya } from "./fake-maya";

const HOST = "127.0.0.1";

test("probe classifies a Maya commandPort", async () => {
  const info = { product: "Maya 2025", version: "2025", apiVersion: 20250300, scene: "", pid: 123 };
  const env = { ok: true, result: info, stdout: "", stderr: "", traceback: "", truncated: false };
  const fake = await startFakeMaya({ kind: "reply", chunks: [sentinelReply(env)] });
  try {
    const status = await probe(HOST, fake.port, 3000);
    assert.equal(status.status, "maya");
    assert.ok(status.status === "maya" && status.info.pid === 123);
  } finally {
    await fake.close();
  }
});

test("probe classifies a python-sourceType commandPort", async () => {
  const fake = await startFakeMaya({
    kind: "reply",
    chunks: ["Traceback (most recent call last):\nNameError: name 'python' is not defined\n\0"],
  });
  try {
    const status = await probe(HOST, fake.port, 3000);
    assert.equal(status.status, "python-commandport");
  } finally {
    await fake.close();
  }
});

test("probe classifies a silent listener as unresponsive", async () => {
  const fake = await startFakeMaya({ kind: "silent" });
  try {
    const status = await probe(HOST, fake.port, 500);
    assert.equal(status.status, "unresponsive");
  } finally {
    await fake.close();
  }
});

test("probe classifies a closed port", async () => {
  const fake = await startFakeMaya({ kind: "silent" });
  const freePort = fake.port;
  await fake.close();
  const status = await probe(HOST, freePort, 500);
  assert.equal(status.status, "closed");
});
