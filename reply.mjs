#!/usr/bin/env node
/**
 * Submit one assistant reply without putting the bearer token on the command line.
 *
 *   node reply.mjs <job_id> <path-to-text-file>
 *
 * The token is read from data/secrets/reply_token (or $ERIC_DATA_DIR).
 * A single trailing newline in the file is removed so shell redirects stay clean.
 */

import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { loadConfig } from "./src/config.mjs";
import { loadReplyToken } from "./src/relay/store.mjs";

function fail(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

const [jobId, file] = process.argv.slice(2);
if (!jobId || !file || process.argv.includes("-h") || process.argv.includes("--help")) {
  fail("用法: node reply.mjs <job_id> <文本文件路径>", 2);
}

const config = loadConfig();
const token = loadReplyToken(config.dataDir);
if (!token) fail("找不到 data/secrets/reply_token。请先启动一次中继，让它生成回复令牌。");

let text;
try {
  text = fs.readFileSync(path.resolve(file), "utf8");
} catch {
  fail("无法读取文本文件");
}
if (text.endsWith("\r\n")) text = text.slice(0, -2);
else if (text.endsWith("\n")) text = text.slice(0, -1);
if (!text) fail("文本文件是空的");

const body = JSON.stringify({ job_id: jobId, text });
const req = http.request(
  {
    host: "127.0.0.1",
    port: config.port,
    path: "/eric/replies",
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
      Authorization: `Bearer ${token}`,
    },
  },
  (res) => {
    const chunks = [];
    res.on("data", (chunk) => chunks.push(chunk));
    res.on("end", () => {
      if (res.statusCode !== 200) {
        fail(`回复失败 HTTP ${res.statusCode}`);
      }
      process.stdout.write("已提交回复\n");
    });
  },
);
req.on("error", () => fail("无法连接 127.0.0.1 上的回复服务。确认中继已启动。"));
req.end(body);
