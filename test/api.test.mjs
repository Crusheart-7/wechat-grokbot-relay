import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

import {
  CHANNEL_VERSION,
  DEFAULT_BOT_AGENT,
  ILINK_APP_CLIENT_VERSION,
  buildClientVersion,
  parseWeixinApiJson,
  sanitizeBotAgent,
} from "../src/ilink/api.mjs";
import { formatLine, registerSecret, rotateLogIfNeeded } from "../src/log.mjs";

describe("iLink JSON and logging", () => {
  it("keeps uint64 message ids that do not fit in a JS number", () => {
    const raw =
      '{"ret":0,"msgs":[{"message_id":9007199254740993,"item_list":[{"msg_id":9007199254740995,"text_item":{"text":"id 9007199254740993 inside"}}]}]}';
    const parsed = parseWeixinApiJson(raw);
    assert.equal(parsed.msgs[0].message_id, "9007199254740993");
    assert.equal(parsed.msgs[0].item_list[0].msg_id, "9007199254740995");
    assert.match(parsed.msgs[0].item_list[0].text_item.text, /9007199254740993/);
  });

  it("encodes the client version and sanitizes bot_agent", () => {
    assert.equal(buildClientVersion("1.0.0"), 65536);
    assert.equal(buildClientVersion("2.4.10"), 132106);
    assert.equal(ILINK_APP_CLIENT_VERSION, buildClientVersion(CHANNEL_VERSION));
    assert.equal(sanitizeBotAgent(""), DEFAULT_BOT_AGENT);
    assert.equal(sanitizeBotAgent("not a token"), DEFAULT_BOT_AGENT);
    assert.equal(sanitizeBotAgent("EricRelay/1.0.0"), "EricRelay/1.0.0");
    assert.equal(sanitizeBotAgent("Widget/2 (lab)"), "Widget/2 (lab)");
  });

  it("never leaves registered secrets in log lines and rotates a file", () => {
    registerSecret("super-secret-token");
    const line = formatLine("info", 'bearer Bearer super-secret-token body {"bot_token":"super-secret-token"}');
    assert.equal(line.includes("super-secret-token"), false);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eric-log-"));
    const file = path.join(dir, "relay.log");
    fs.writeFileSync(file, "x".repeat(50));
    assert.equal(rotateLogIfNeeded(file, 20), true);
    assert.equal(fs.existsSync(`${file}.1`), true);
    assert.equal(fs.existsSync(file), false);
  });
});
