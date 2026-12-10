import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

import { ILINK_APP_CLIENT_VERSION, ILINK_APP_ID } from "../src/ilink/api.mjs";
import { runLogin } from "../src/ilink/login.mjs";
import { modeOf, tempDataDir } from "../support/helpers.mjs";

function header(init, name) {
  const value = init?.headers?.[name] ?? init?.headers?.[name.toLowerCase()];
  if (value != null) return value;
  const found = Object.entries(init?.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found?.[1];
}

function scriptedFetch(baseUrl, script) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === "ilinkai.weixin.qq.com" || u.hostname === "novac2c.cdn.weixin.qq.com") {
      throw new Error(`refusing real host ${u.hostname}`);
    }
    calls.push({ url: u, init });
    const step = script(u, calls);
    return new Response(JSON.stringify(step), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { calls, fetchImpl, baseUrl };
}

describe("QR login", () => {
  it("walks verify_code and redirect checks, then stores only the owner", async () => {
    const dataDir = tempDataDir();
    const baseUrl = "http://127.0.0.1:9";
    const token = "bot-token-owner-value";
    const logs = [];
    const stdout = [];
    let statusStep = 0;
    const { calls, fetchImpl } = scriptedFetch(baseUrl, (url) => {
      if (url.pathname.endsWith("/get_bot_qrcode")) {
        return {
          qrcode: "qr-value",
          qrcode_img_content: "https://novac2c.cdn.weixin.qq.com/c2c/do-not-fetch",
        };
      }
      statusStep += 1;
      if (statusStep === 1) return { status: "need_verifycode" };
      if (statusStep === 2) return { status: "scaned" };
      if (statusStep === 3) return { status: "scaned_but_redirect", redirect_host: "evil.example" };
      if (statusStep === 4) return { status: "scaned_but_redirect", redirect_host: "region.weixin.qq.com" };
      return {
        status: "confirmed",
        bot_token: token,
        ilink_bot_id: "bot-id-1",
        ilink_user_id: "owner-user",
        baseurl: baseUrl,
      };
    });

    const result = await runLogin({
      dataDir,
      ilinkBaseUrl: baseUrl,
      fetchImpl,
      pollIntervalMs: 0,
      timeoutMs: 4000,
      qrTimeoutMs: 1000,
      readVerifyCode: async () => "2468",
      stdout: { write: (chunk) => stdout.push(String(chunk)) },
      log: (_level, message) => logs.push(message),
    });

    assert.equal(result.connected, true);
    assert.equal(result.ilinkUserId, "owner-user");
    const qrPost = calls.find((call) => call.url.pathname.endsWith("/get_bot_qrcode"));
    assert.equal(header(qrPost.init, "AuthorizationType"), "ilink_bot_token");
    assert.equal(header(qrPost.init, "iLink-App-Id"), ILINK_APP_ID);
    assert.equal(header(qrPost.init, "iLink-App-ClientVersion"), String(ILINK_APP_CLIENT_VERSION));
    assert.equal(header(qrPost.init, "Authorization"), undefined);
    const uin = Buffer.from(header(qrPost.init, "X-WECHAT-UIN"), "base64").toString("utf8");
    assert.match(uin, /^\d+$/);
    assert.ok(Number(uin) < 2 ** 32);
    assert.deepEqual(JSON.parse(qrPost.init.body), { local_token_list: [] });

    const polls = calls.filter((call) => call.url.pathname.endsWith("/get_qrcode_status"));
    assert.equal(header(polls[0].init, "Authorization"), undefined);
    assert.equal(header(polls[0].init, "AuthorizationType"), undefined);
    assert.equal(header(polls[0].init, "X-WECHAT-UIN"), undefined);
    assert.equal(header(polls[0].init, "iLink-App-Id"), "bot");
    assert.equal(polls[1].url.searchParams.get("verify_code"), "2468");
    assert.equal(polls[2].url.searchParams.get("verify_code"), null);
    assert.equal(polls[3].url.origin, baseUrl);
    assert.equal(polls[4].url.origin, "https://region.weixin.qq.com");
    assert.equal(
      calls.some((call) => call.url.hostname === "evil.example" || call.url.hostname.includes("novac2c")),
      false,
    );

    const session = JSON.parse(fs.readFileSync(path.join(dataDir, "secrets", "bot_session.json"), "utf8"));
    assert.equal(session.bot_token, token);
    assert.equal(session.ilink_user_id, "owner-user");
    assert.equal(session.baseurl, baseUrl);
    const allow = JSON.parse(fs.readFileSync(path.join(dataDir, "allowlist.json"), "utf8"));
    assert.deepEqual(allow.owners, ["owner-user"]);
    assert.equal(modeOf(path.join(dataDir, "secrets", "bot_session.json")), 0o600);
    assert.equal(modeOf(path.join(dataDir, "allowlist.json")), 0o600);
    const png = fs.readFileSync(path.join(dataDir, "login-qr.png"));
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(modeOf(path.join(dataDir, "login-qr.png")), 0o600);
    const shown = stdout.join("");
    assert.match(shown, /novac2c\.cdn\.weixin\.qq\.com/);
    assert.match(shown, /\x1b\[40m/);
    assert.equal(shown.includes(token), false);
    assert.equal(logs.join("\n").includes(token), false);
  });

  it("does not save a token when the confirmed baseurl fails host checks", async () => {
    const dataDir = tempDataDir();
    const fetchImpl = async (url) => {
      const u = new URL(url);
      const body = u.pathname.endsWith("/get_bot_qrcode")
        ? { qrcode: "qr", qrcode_img_content: "https://example.test/qr" }
        : {
            status: "confirmed",
            bot_token: "should-not-save",
            ilink_bot_id: "bot",
            ilink_user_id: "owner",
            baseurl: "https://evil.example/steal",
          };
      return new Response(JSON.stringify(body), { status: 200 });
    };
    await assert.rejects(
      () =>
        runLogin({
          dataDir,
          ilinkBaseUrl: "http://127.0.0.1:9",
          fetchImpl,
          pollIntervalMs: 0,
          timeoutMs: 2000,
          stdout: { write() {} },
          log() {},
        }),
      /baseurl/,
    );
    assert.equal(fs.existsSync(path.join(dataDir, "secrets", "bot_session.json")), false);
  });
});
