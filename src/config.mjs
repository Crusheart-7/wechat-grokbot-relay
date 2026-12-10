import path from "node:path";

function num(value, fallback) {
  if (value == null || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(env.ERIC_DATA_DIR || path.join(process.cwd(), "data"));
  return {
    dataDir,
    ilinkBaseUrl: (env.ILINK_BASE_URL || "").trim(),
    port: num(env.ERIC_REPLY_PORT, 8787),
    routeTag: (env.ILINK_ROUTE_TAG || "").trim(),
    botAgent: (env.BOT_AGENT || "").trim(),
    jobTtlMs: num(env.JOB_TTL_MS, 24 * 60 * 60 * 1000),
    longPollTimeoutMs: num(env.ILINK_LONG_POLL_MS, 35_000),
    emptyPollDelayMs: num(env.ILINK_EMPTY_POLL_MS, 250),
    webhookBackoffBaseMs: num(env.WEBHOOK_BACKOFF_BASE_MS, 1000),
    webhookTimeoutMs: num(env.WEBHOOK_TIMEOUT_MS, 10_000),
    sendTimeoutMs: num(env.ILINK_SEND_TIMEOUT_MS, 15_000),
    qrTimeoutMs: num(env.ILINK_QR_TIMEOUT_MS, 35_000),
    sessionPauseMs: num(env.ILINK_SESSION_PAUSE_MS, 60 * 60 * 1000),
    logFile: (env.ERIC_LOG_FILE || "").trim(),
    logMaxBytes: num(env.LOG_MAX_BYTES, 1024 * 1024),
  };
}
