import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { ILINK_APP_CLIENT_VERSION } from "../src/ilink/api.mjs";
import { startRelay } from "../src/relay/service.mjs";
import { loadContextTokens, loadReplyToken, saveSession } from "../src/relay/store.mjs";
import {
  delay,
  modeOf,
  ownerMessage,
  postJson,
  startIlinkMock,
  startWebhookMock,
  tempDataDir,
  waitFor,
  writeWebhook,
} from "../support/helpers.mjs";

function seed(dataDir, ilinkBaseUrl, user = "owner-user") {
  saveSession(dataDir, {
    bot_token: "bot-token-owner-value",
    ilink_user_id: user,
    ilink_bot_id: "bot-id-1",
    baseurl: ilinkBaseUrl,
    saved_at: new Date().toISOString(),
  });
}

async function boot(t, { webhook, jobTtlMs = 60_000, sendTimeoutMs = 2000, backoff = 1000, user } = {}) {
  const ilink = await startIlinkMock();
  const dataDir = tempDataDir();
  seed(dataDir, ilink.baseUrl, user);
  const hook = await startWebhookMock(webhook ?? (async () => 200));
  writeWebhook(dataDir, hook.url, "webhook-key-owner");
  const logs = [];
  const relay = await startRelay({
    dataDir,
    ilinkBaseUrl: ilink.baseUrl,
    port: 0,
    jobTtlMs,
    sendTimeoutMs,
    webhookBackoffBaseMs: backoff,
    webhookTimeoutMs: 2000,
    longPollTimeoutMs: 4000,
    emptyPollDelayMs: 30,
    log: (_level, message) => logs.push(message),
  });
  t.after(async () => {
    await relay.stop().catch(() => {});
    await ilink.close().catch(() => {});
    await hook.close().catch(() => {});
  });
  return { ilink, hook, relay, dataDir, logs };
}

describe("relay", { concurrency: false }, () => {
  it("refuses to start when the allowlist is empty", async () => {
    const dataDir = tempDataDir();
    await assert.rejects(() => startRelay({ dataDir, ilinkBaseUrl: "http://127.0.0.1:9", port: 0, log() {} }), {
      code: "ALLOWLIST_EMPTY",
    });
    assert.equal(fs.existsSync(path.join(dataDir, "secrets", "reply_token")), false);
    const child = spawn(process.execPath, ["src/cli.mjs", "serve"], {
      cwd: path.resolve("."),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ERIC_DATA_DIR: dataDir,
        ILINK_BASE_URL: "http://127.0.0.1:9",
      },
    });
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("cli did not exit"));
      }, 4000);
      child.on("exit", (status) => {
        clearTimeout(timer);
        resolve(status);
      });
    });
    assert.equal(code, 2);
  });

  it("forwards an allowlisted message once and rejects a stranger", async (t) => {
    const { ilink, hook, relay, dataDir, logs } = await boot(t);
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-1",
      msgs: [
        ownerMessage({ id: "m-owner", seq: 1, from: "owner-user", text: "hello eric", token: "ctx-owner-token" }),
        ownerMessage({ id: "m-stranger", seq: 2, from: "stranger-user", text: "steal", token: "ctx-stranger-token" }),
      ],
    });
    await waitFor(() => hook.calls.length === 1);
    await delay(80);
    assert.equal(hook.calls.length, 1);
    const call = hook.calls[0];
    assert.equal(call.headers.authorization, "Bearer webhook-key-owner");
    assert.equal(call.body.from, "owner-user");
    assert.equal(call.body.text, "hello eric");
    assert.equal(typeof call.body.job_id, "string");
    assert.equal(typeof call.body.received_at, "string");
    assert.equal("context_token" in call.body, false);
    assert.equal(relay.stats.rejected, 1);
    const tokens = loadContextTokens(dataDir);
    assert.equal(tokens["owner-user"], "ctx-owner-token");
    assert.equal(tokens["stranger-user"], undefined);
    assert.equal(JSON.stringify(tokens).includes("ctx-stranger-token"), false);

    const update = ilink.updates[0];
    assert.equal(update.body.get_updates_buf, "");
    assert.equal(update.headers.authorization, "Bearer bot-token-owner-value");
    assert.equal(update.headers.authorizationtype, "ilink_bot_token");
    assert.equal(update.headers["ilink-app-id"], "bot");
    assert.equal(update.headers["ilink-app-clientversion"], String(ILINK_APP_CLIENT_VERSION));
    assert.equal(update.body.base_info.channel_version, "1.0.0");
    assert.equal(update.body.base_info.bot_agent, "EricRelay/1.0.0");

    const health = await fetch(`${relay.url}/healthz`);
    assert.equal(health.status, 200);
    const addr = relay.host;
    assert.equal(addr, "127.0.0.1");
    assert.equal(modeOf(path.join(dataDir, "secrets", "reply_token")), 0o600);
    assert.equal(modeOf(path.join(dataDir, "cursor.json")), 0o600);
    assert.equal(modeOf(path.join(dataDir, "secrets", "context_tokens.json")), 0o600);
    const jobFile = fs.readdirSync(path.join(dataDir, "jobs")).find((name) => name.endsWith(".json"));
    assert.equal(modeOf(path.join(dataDir, "jobs", jobFile)), 0o600);
    assert.equal(logs.join("\n").includes("bot-token-owner-value"), false);
    assert.equal(logs.join("\n").includes("ctx-owner-token"), false);
    assert.equal(logs.join("\n").includes("webhook-key-owner"), false);

    const token = loadReplyToken(dataDir);
    const sent = await postJson(`${relay.url}/eric/replies`, {
      token,
      body: { job_id: call.body.job_id, text: "reply-owner" },
    });
    assert.equal(sent.status, 200);
    assert.equal(ilink.sends.length, 1);
    assert.equal(ilink.sends[0].body.msg.to_user_id, "owner-user");
    assert.equal(ilink.sends[0].body.msg.context_token, "ctx-owner-token");
    assert.equal(ilink.sends[0].body.msg.item_list[0].text_item.text, "reply-owner");
    assert.equal(ilink.sends[0].body.msg.message_type, 2);
    assert.equal(ilink.sends[0].body.msg.message_state, 2);
  });

  it("keeps each job on the context_token captured for that message", async (t) => {
    const { ilink, hook, relay, dataDir } = await boot(t);
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-ctx",
      msgs: [
        ownerMessage({ id: "a1", seq: 1, from: "owner-user", text: "first", token: "ctx-owner-ONE" }),
        ownerMessage({ id: "a2", seq: 2, from: "owner-user", text: "second", token: "ctx-owner-TWO" }),
        ownerMessage({ id: "bad", seq: 3, from: "other-user", text: "nope", token: "ctx-other-NO" }),
      ],
    });
    await waitFor(() => hook.calls.length === 2);
    assert.deepEqual(
      hook.calls.map((call) => call.body.text),
      ["first", "second"],
    );
    assert.equal(loadContextTokens(dataDir)["owner-user"], "ctx-owner-TWO");
    assert.equal(JSON.stringify(loadContextTokens(dataDir)).includes("ctx-other-NO"), false);
    const token = loadReplyToken(dataDir);
    for (const [index, expected] of [
      [0, "ctx-owner-ONE"],
      [1, "ctx-owner-TWO"],
    ]) {
      const res = await postJson(`${relay.url}/eric/replies`, {
        token,
        body: { job_id: hook.calls[index].body.job_id, text: `answer-${index}` },
      });
      assert.equal(res.status, 200);
      assert.equal(ilink.sends[index].body.msg.context_token, expected);
      assert.equal(ilink.sends[index].body.msg.to_user_id, "owner-user");
    }
    assert.equal(ilink.sends.length, 2);
  });

  it("processes one conversation serially", async (t) => {
    const events = [];
    let release;
    const { ilink } = await boot(t, {
      webhook: async (body) => {
        events.push(`start:${body.text}`);
        if (body.text === "one") {
          await new Promise((resolve) => {
            release = resolve;
          });
        }
        events.push(`end:${body.text}`);
        return 200;
      },
    });
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-serial",
      msgs: [
        ownerMessage({ id: "s1", seq: 1, from: "owner-user", text: "one", token: "ctx-serial" }),
        ownerMessage({ id: "s2", seq: 2, from: "owner-user", text: "two", token: "ctx-serial" }),
      ],
    });
    await waitFor(() => events.includes("start:one"));
    await delay(60);
    assert.deepEqual(events, ["start:one"]);
    release();
    await waitFor(() => events.includes("end:two"));
    assert.deepEqual(events, ["start:one", "end:one", "start:two", "end:two"]);
  });

  it("ignores a duplicate message id", async (t) => {
    const { ilink, hook } = await boot(t);
    const msg = ownerMessage({ id: "dup-1", seq: 7, from: "owner-user", text: "once", token: "ctx-dup" });
    ilink.pushUpdate({ ret: 0, get_updates_buf: "cursor-dup", msgs: [msg, { ...msg }] });
    await waitFor(() => hook.calls.length === 1);
    ilink.pushUpdate({ ret: 0, get_updates_buf: "cursor-dup-2", msgs: [msg] });
    await delay(150);
    assert.equal(hook.calls.length, 1);
  });

  it("parses two uint64 message ids that would collapse in a JS number", async (t) => {
    const { ilink, hook } = await boot(t);
    ilink.pushUpdate({
      raw: JSON.stringify({
        ret: 0,
        get_updates_buf: "cursor-big",
        msgs: [],
      }).replace(
        '"msgs":[]',
        `"msgs":[${[
          '{"message_id":9007199254740993,"seq":1,"from_user_id":"owner-user","message_type":1,"context_token":"ctx-big-a","item_list":[{"type":1,"text_item":{"text":"big-a"}}]}',
          '{"message_id":9007199254740995,"seq":2,"from_user_id":"owner-user","message_type":1,"context_token":"ctx-big-b","item_list":[{"type":1,"text_item":{"text":"big-b"}}]}',
        ].join(",")}]`,
      ),
    });
    await waitFor(() => hook.calls.length === 2);
    assert.deepEqual(
      hook.calls.map((call) => call.body.text).sort(),
      ["big-a", "big-b"],
    );
  });

  it("retries a failed webhook and does not deliver twice after 200", async (t) => {
    let n = 0;
    const times = [];
    const { ilink, hook } = await boot(t, {
      backoff: 80,
      webhook: async () => {
        times.push(Date.now());
        n += 1;
        return n === 1 ? 500 : 200;
      },
    });
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-retry",
      msgs: [ownerMessage({ id: "retry-1", seq: 1, from: "owner-user", text: "retry-me", token: "ctx-retry" })],
    });
    await waitFor(() => n === 2);
    await delay(200);
    assert.equal(n, 2);
    assert.ok(times[1] - times[0] >= 60);
    assert.equal(hook.calls[0].body.job_id, hook.calls[1].body.job_id);
    assert.equal(hook.calls[0].body.text, "retry-me");
  });

  it("resumes the cursor after restart and does not forward the same message again", async (t) => {
    const ilink = await startIlinkMock();
    const dataDir = tempDataDir();
    seed(dataDir, ilink.baseUrl);
    const hook = await startWebhookMock(async () => 200);
    writeWebhook(dataDir, hook.url, "webhook-key-owner");
    const opts = {
      dataDir,
      ilinkBaseUrl: ilink.baseUrl,
      port: 0,
      longPollTimeoutMs: 4000,
      emptyPollDelayMs: 20,
      log() {},
    };
    let relay = await startRelay(opts);
    t.after(async () => {
      await relay.stop().catch(() => {});
      await ilink.close().catch(() => {});
      await hook.close().catch(() => {});
    });
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-A",
      msgs: [ownerMessage({ id: "stay-1", seq: 1, from: "owner-user", text: "persist", token: "ctx-persist" })],
    });
    await waitFor(() => hook.calls.length === 1);
    await waitFor(() => ilink.updates.length >= 2);
    assert.equal(ilink.updates[0].body.get_updates_buf, "");
    assert.equal(ilink.updates[1].body.get_updates_buf, "cursor-A");
    const seen = ilink.updates.length;
    await relay.stop();
    relay = await startRelay(opts);
    await waitFor(() => ilink.updates.length > seen);
    assert.equal(ilink.updates.at(-1).body.get_updates_buf, "cursor-A");
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-B",
      msgs: [ownerMessage({ id: "stay-1", seq: 1, from: "owner-user", text: "persist", token: "ctx-persist" })],
    });
    await delay(200);
    assert.equal(hook.calls.length, 1);
  });

  it("sends one reply when duplicate requests arrive together", async (t) => {
    const { ilink, hook, relay, dataDir } = await boot(t);
    const release = ilink.holdSends();
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-once",
      msgs: [ownerMessage({ id: "once-1", seq: 1, from: "owner-user", text: "ping", token: "ctx-once" })],
    });
    await waitFor(() => hook.calls.length === 1);
    const token = loadReplyToken(dataDir);
    const body = { job_id: hook.calls[0].body.job_id, text: "pong" };
    const first = postJson(`${relay.url}/eric/replies`, { token, body });
    const second = postJson(`${relay.url}/eric/replies`, { token, body });
    await waitFor(() => ilink.sends.length === 1);
    await delay(40);
    assert.equal(ilink.sends.length, 1);
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200);
    assert.equal(ilink.sends.length, 1);
    assert.equal(ilink.sends[0].body.msg.context_token, "ctx-once");
    const again = await postJson(`${relay.url}/eric/replies`, { token, body });
    assert.equal(again.status, 200);
    assert.equal(again.json.status, "already_sent");
    assert.equal(ilink.sends.length, 1);
  });

  it("does not resend when sendmessage ends ambiguously", async (t) => {
    const { ilink, hook, relay, dataDir } = await boot(t, { sendTimeoutMs: 400 });
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-amb",
      msgs: [ownerMessage({ id: "amb-1", seq: 1, from: "owner-user", text: "amb", token: "ctx-amb" })],
    });
    await waitFor(() => hook.calls.length === 1);
    ilink.setSendMode("hang");
    const token = loadReplyToken(dataDir);
    const body = { job_id: hook.calls[0].body.job_id, text: "do-not-repeat" };
    const pending = postJson(`${relay.url}/eric/replies`, { token, body });
    await waitFor(() => ilink.sends.length === 1);
    const first = await pending;
    assert.equal(first.status, 502);
    assert.equal(first.json.error, "ambiguous_send");
    const second = await postJson(`${relay.url}/eric/replies`, { token, body });
    assert.equal(second.status, 409);
    assert.equal(ilink.sends.length, 1);
  });

  it("rejects an unknown job, an expired job, and a bad reply token", async (t) => {
    const { ilink, hook, relay, dataDir } = await boot(t, { jobTtlMs: 80 });
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-exp",
      msgs: [ownerMessage({ id: "exp-1", seq: 1, from: "owner-user", text: "soon", token: "ctx-exp" })],
    });
    await waitFor(() => hook.calls.length === 1);
    const token = loadReplyToken(dataDir);
    const missing = await postJson(`${relay.url}/eric/replies`, {
      token,
      body: { job_id: `job_${"ab".repeat(16)}`, text: "nope" },
    });
    assert.equal(missing.status, 404);
    const bad = await postJson(`${relay.url}/eric/replies`, {
      token: "not-the-real-token",
      body: { job_id: hook.calls[0].body.job_id, text: "nope" },
    });
    assert.equal(bad.status, 401);
    const anon = await postJson(`${relay.url}/eric/replies`, {
      body: { job_id: hook.calls[0].body.job_id, text: "nope" },
    });
    assert.equal(anon.status, 401);
    await delay(120);
    const expired = await postJson(`${relay.url}/eric/replies`, {
      token,
      body: { job_id: hook.calls[0].body.job_id, text: "too late" },
    });
    assert.equal(expired.status, 410);
    assert.equal(ilink.sends.length, 0);
  });

  it("submits a reply from reply.mjs without putting the token on the command line", async (t) => {
    const { ilink, hook, relay, dataDir } = await boot(t);
    ilink.pushUpdate({
      ret: 0,
      get_updates_buf: "cursor-cli",
      msgs: [ownerMessage({ id: "cli-1", seq: 1, from: "owner-user", text: "cli", token: "ctx-cli-token" })],
    });
    await waitFor(() => hook.calls.length === 1);
    const token = loadReplyToken(dataDir);
    const file = path.join(dataDir, "answer.txt");
    fs.writeFileSync(file, "来自文件的回复\n");
    const child = spawn(process.execPath, ["reply.mjs", hook.calls[0].body.job_id, file], {
      cwd: path.resolve("."),
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        ERIC_DATA_DIR: dataDir,
        ERIC_REPLY_PORT: String(relay.port),
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`reply.mjs hung stdout=${stdout} stderr=${stderr}`));
      }, 4000);
      child.on("exit", (status) => {
        clearTimeout(timer);
        resolve(status);
      });
    });
    assert.equal(code, 0, stderr);
    assert.match(stdout, /已提交回复/);
    assert.equal(stdout.includes(token), false);
    assert.equal(stderr.includes(token), false);
    assert.equal(child.spawnargs.some((arg) => String(arg).includes(token)), false);
    assert.equal(ilink.sends.length, 1);
    assert.equal(ilink.sends[0].body.msg.text ? ilink.sends[0].body.msg.item_list[0].text_item.text : ilink.sends[0].body.msg.item_list[0].text_item.text, "来自文件的回复");
    assert.equal(ilink.sends[0].body.msg.context_token, "ctx-cli-token");
  });
});
