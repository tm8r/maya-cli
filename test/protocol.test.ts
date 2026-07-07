import { test } from "node:test";
import * as assert from "node:assert/strict";
import {
  buildExecCommand,
  buildPingCommand,
  classifyErrorReply,
  isErrorReplyText,
  scanReply,
} from "../src/protocol";
import { sentinelReply } from "./fake-maya";

test("buildExecCommand produces a MEL-safe single statement under bufferSize", () => {
  const cmd = buildExecCommand("C:\\Users\\日本語ユーザー\\AppData\\Local\\Temp\\maya-cli-1.json");
  assert.ok(cmd.startsWith('python("'));
  assert.ok(cmd.endsWith('");'));
  // Inside the MEL string literal only base64 + the fixed wrapper — no quotes/backslashes.
  const inner = cmd.slice('python("'.length, -'");'.length);
  assert.ok(!inner.includes('"'));
  assert.ok(!inner.includes("\\"));
  assert.ok(cmd.length < 4096, `command too long: ${cmd.length}`);
});

test("exec bootstrap embeds the temp path as a valid Python literal", () => {
  const p = "C:\\Temp\\maya-cli-abc.json";
  const cmd = buildExecCommand(p);
  const b64 = /b64decode\('([A-Za-z0-9+/=]+)'\)/.exec(cmd)?.[1];
  assert.ok(b64);
  const source = Buffer.from(b64, "base64").toString("utf-8");
  assert.ok(source.includes(JSON.stringify(p)));
  assert.ok(source.includes("_MAYA_CLI_OUT"));
});

test("buildPingCommand stays under bufferSize", () => {
  assert.ok(buildPingCommand().length < 4096);
});

test("scanReply finds the sentinel in a clean reply", () => {
  const env = { ok: true, result: "2", stdout: "", stderr: "", traceback: "", truncated: false };
  const parsed = scanReply(sentinelReply(env));
  assert.deepEqual(parsed, env);
});

test("scanReply survives echo chatter and warning lines around the sentinel", () => {
  const env = { ok: true, result: null, stdout: "hi\n", stderr: "", traceback: "", truncated: false };
  const noisy = `python("...");\n\0// Warning: something //\n\0${sentinelReply(env)}trailing`;
  assert.deepEqual(scanReply(noisy), env);
});

test("scanReply round-trips Japanese text", () => {
  const env = { ok: true, result: null, stdout: "こんにちは世界\n", stderr: "", traceback: "", truncated: false };
  const parsed = scanReply(sentinelReply(env));
  assert.equal(parsed?.stdout, "こんにちは世界\n");
});

test("scanReply returns null when there is no sentinel", () => {
  assert.equal(scanReply("// Error: some MEL error //\n\0"), null);
  assert.equal(scanReply(""), null);
});

test("scanReply ignores a sentinel with corrupt payload", () => {
  assert.equal(scanReply("MAYACLI1:!!!notbase64"), null);
  const badJson = "MAYACLI1:" + Buffer.from("not json", "utf-8").toString("base64");
  assert.equal(scanReply(badJson), null);
});

test("scanReply skips a corrupt sentinel-like prefix and finds the real envelope", () => {
  const env = { ok: true, result: "2", stdout: "", stderr: "", traceback: "", truncated: false };
  const corrupt = "MAYACLI1:" + Buffer.from("not json", "utf-8").toString("base64");
  assert.deepEqual(scanReply(`${corrupt}\n\0${sentinelReply(env)}`), env);
});

test("isErrorReplyText matches only known error shapes", () => {
  assert.ok(isErrorReplyText("// Error: line 1: Cannot find procedure //\n\0"));
  assert.ok(isErrorReplyText("Traceback (most recent call last):\n  ...\n\0"));
  assert.ok(isErrorReplyText("NameError: name 'python' is not defined\n\0"));
  // Warnings, echo chatter, and plain output must NOT arm the settle timer.
  assert.ok(!isErrorReplyText("// Warning: something benign //\n\0"));
  assert.ok(!isErrorReplyText('python("...");\n\0'));
  assert.ok(!isErrorReplyText("some plain reply\n\0"));
  assert.ok(!isErrorReplyText(""));
});

test("classifyErrorReply detects python-sourceType ports", () => {
  const reply = "Traceback (most recent call last):\nNameError: name 'python' is not defined\n\0";
  const cls = classifyErrorReply(reply);
  assert.ok(cls.isError);
  assert.ok(cls.hint?.includes("python-sourceType"));
});

test("classifyErrorReply flags MEL errors without a hint", () => {
  const cls = classifyErrorReply('// Error: line 1: Cannot find procedure "bogus". //\n\0');
  assert.ok(cls.isError);
  assert.equal(cls.hint, undefined);
});
