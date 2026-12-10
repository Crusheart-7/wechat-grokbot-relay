#!/usr/bin/env node
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { loadConfig } from "./config.mjs";
import { initLog, log } from "./log.mjs";
import { runLogin } from "./ilink/login.mjs";
import { AllowlistEmptyError, startRelay } from "./relay/service.mjs";

async function promptVerifyCode(prompt) {
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(prompt);
    return answer.trim();
  } finally {
    rl.close();
  }
}

export async function main(argv = process.argv.slice(2)) {
  const config = loadConfig();
  if (config.logFile) initLog(config.logFile, { maxBytes: config.logMaxBytes });
  const cmd = argv[0];
  if (cmd === "login") {
    if (!config.ilinkBaseUrl) {
      log("error", "请设置 ILINK_BASE_URL，例如 https://ilinkai.weixin.qq.com");
      process.exitCode = 2;
      return;
    }
    try {
      await runLogin({
        dataDir: config.dataDir,
        ilinkBaseUrl: config.ilinkBaseUrl,
        routeTag: config.routeTag,
        qrTimeoutMs: config.qrTimeoutMs,
        readVerifyCode: promptVerifyCode,
      });
    } catch (err) {
      log("error", err?.message || "登录失败");
      process.exitCode = 1;
    }
    return;
  }
  if (cmd === "serve") {
    let relay;
    try {
      relay = await startRelay();
    } catch (err) {
      log("error", err?.message || "启动失败");
      process.exitCode = err instanceof AllowlistEmptyError || err?.code === "ALLOWLIST_EMPTY" ? 2 : 1;
      return;
    }
    let stopping = false;
    const shutdown = async () => {
      if (stopping) return;
      stopping = true;
      try {
        await relay.stop();
      } finally {
        process.exit(0);
      }
    };
    process.on("SIGINT", () => {
      void shutdown();
    });
    process.on("SIGTERM", () => {
      void shutdown();
    });
    return;
  }
  log("error", "用法: node src/cli.mjs <login|serve>");
  process.exitCode = 2;
}

const invokedDirectly = process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop()) 
  ? process.argv[1].endsWith("cli.mjs")
  : false;

if (invokedDirectly || process.argv[1]?.endsWith("/cli.mjs") || process.argv[1]?.endsWith("\\cli.mjs")) {
  await main();
}
