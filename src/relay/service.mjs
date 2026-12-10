import crypto from "node:crypto";

import {
  getUpdates,
  notifyStart,
  notifyStop,
  sendTextMessage,
  IlinkRequestError,
} from "../ilink/api.mjs";
import { assertOperatorBaseUrl } from "../ilink/hosts.mjs";
import { loadConfig } from "../config.mjs";
import { log as defaultLog } from "../log.mjs";
import { closeServer, startReplyServer } from "./server.mjs";
import {
  ensureLayout,
  ensureReplyToken,
  isJobId,
  jobIdForKey,
  listJobs,
  loadAllowlist,
  loadCursor,
  loadDedupe,
  loadJob,
  loadReplyToken,
  loadSession,
  loadWebhook,
  nextOrder,
  rememberDedupe,
  saveContextToken,
  saveCursor,
  saveDedupe,
  saveJob,
} from "./store.mjs";

export class AllowlistEmptyError extends Error {
  constructor() {
    super("ALLOWLIST_EMPTY: 允许名单为空：请先运行 login，用机主微信扫码后再启动。");
    this.name = "AllowlistEmptyError";
    this.code = "ALLOWLIST_EMPTY";
  }
}

function emit(log, level, message) {
  (log ?? defaultLog)(level, message);
}

export function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal?.aborted || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function messageIdOf(msg) {
  if (typeof msg.message_id === "string" && msg.message_id.trim()) return msg.message_id.trim();
  if (typeof msg.message_id === "number" && Number.isSafeInteger(msg.message_id)) return String(msg.message_id);
  for (const item of msg.item_list ?? []) {
    if (typeof item?.msg_id === "string" && item.msg_id.trim()) return item.msg_id.trim();
  }
  return "";
}

function extractText(msg) {
  for (const item of msg.item_list ?? []) {
    if (item?.type === 1 && typeof item.text_item?.text === "string") return item.text_item.text;
    if (item?.type === 3 && typeof item.voice_item?.text === "string" && item.voice_item.text) {
      return item.voice_item.text;
    }
  }
  return "";
}

function nextQueued(ctx, user) {
  return listJobs(ctx.dataDir)
    .filter((job) => job.from === user && job.state === "queued")
    .sort((a, b) => a.order - b.order)[0];
}

function scheduleRetry(ctx, job) {
  job.attempts = (job.attempts || 0) + 1;
  const shift = Math.min(job.attempts - 1, 6);
  const delay = Math.min(30_000, ctx.webhookBackoffBaseMs * 2 ** shift);
  job.next_attempt_at = ctx.now() + delay;
  job.state = "queued";
  saveJob(ctx.dataDir, job);
}

async function postWebhook(ctx, job) {
  const cfg = loadWebhook(ctx.dataDir);
  if (!cfg) {
    const err = new Error("webhook not configured");
    err.retryable = true;
    throw err;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ctx.webhookTimeoutMs);
  const onAbort = () => controller.abort();
  ctx.abort.signal.addEventListener("abort", onAbort, { once: true });
  try {
    const body = JSON.stringify({
      job_id: job.job_id,
      from: job.from,
      text: job.text,
      received_at: job.received_at,
    });
    const res = await ctx.fetchImpl(cfg.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.key}`,
      },
      body,
      signal: controller.signal,
    });
    return res.status;
  } finally {
    clearTimeout(timer);
    ctx.abort.signal.removeEventListener("abort", onAbort);
  }
}

async function deliver(ctx, job) {
  const fresh = loadJob(ctx.dataDir, job.job_id);
  if (!fresh || fresh.state !== "queued") return;
  if ((fresh.next_attempt_at || 0) > ctx.now()) return;
  fresh.state = "delivering";
  saveJob(ctx.dataDir, fresh);
  let status = 0;
  try {
    status = await postWebhook(ctx, fresh);
  } catch (err) {
    if (ctx.abort.signal.aborted) {
      fresh.state = "queued";
      saveJob(ctx.dataDir, fresh);
      return;
    }
    emit(ctx.log, "info", `webhook retry job=${fresh.job_id} reason=network`);
    scheduleRetry(ctx, fresh);
    return;
  }
  if (status === 200) {
    fresh.state = "awaiting_reply";
    fresh.delivered_at = new Date(ctx.now()).toISOString();
    saveJob(ctx.dataDir, fresh);
    ctx.stats.forwarded += 1;
    emit(ctx.log, "info", `webhook accepted job=${fresh.job_id}`);
    return;
  }
  if (status >= 500 || status === 408 || status === 429) {
    emit(ctx.log, "info", `webhook retry job=${fresh.job_id} status=${status}`);
    scheduleRetry(ctx, fresh);
    return;
  }
  fresh.state = "delivery_failed";
  saveJob(ctx.dataDir, fresh);
  emit(ctx.log, "info", `webhook rejected job=${fresh.job_id} status=${status}`);
}

function kick(ctx, user) {
  if (ctx.abort.signal.aborted) return;
  if (!user || ctx.active.has(user)) return;
  ctx.active.add(user);
  ctx.workers.push(worker(ctx, user));
}

async function worker(ctx, user) {
  try {
    while (!ctx.abort.signal.aborted) {
      const job = nextQueued(ctx, user);
      if (!job) return;
      const wait = (job.next_attempt_at || 0) - ctx.now();
      if (wait > 0) {
        await sleep(wait, ctx.abort.signal);
        continue;
      }
      await deliver(ctx, job);
    }
  } finally {
    ctx.active.delete(user);
    if (!ctx.abort.signal.aborted && nextQueued(ctx, user)) kick(ctx, user);
  }
}

function markSeen(ctx, keys) {
  const now = ctx.now();
  for (const key of keys) rememberDedupe(ctx.dedupe, key, now);
  saveDedupe(ctx.dataDir, ctx.dedupe);
}

function ingest(ctx, msgs) {
  for (const msg of msgs) {
    ctx.stats.inbound += 1;
    const from = typeof msg?.from_user_id === "string" ? msg.from_user_id.trim() : "";
    const id = messageIdOf(msg ?? {});
    const seq = typeof msg?.seq === "number" && Number.isFinite(msg.seq) ? msg.seq : null;
    const keys = [];
    if (id) keys.push(`mid:${id}`);
    if (seq != null && from) keys.push(`seq:${from}:${seq}`);
    if (keys.length === 0) {
      emit(ctx.log, "info", "inbound ignored reason=no_id");
      continue;
    }
    const primary = keys[0];
    const jobId = jobIdForKey(primary);
    const seen = keys.some((key) => ctx.dedupe.has(key)) || loadJob(ctx.dataDir, jobId);
    if (seen) {
      markSeen(ctx, keys);
      ctx.stats.duplicates += 1;
      emit(ctx.log, "info", "inbound ignored reason=duplicate");
      continue;
    }
    const group = typeof msg.group_id === "string" && msg.group_id.trim();
    const text = extractText(msg);
    const allowed = from && ctx.allow.has(from);
    if (group || msg.message_type === 2 || !allowed || !text) {
      markSeen(ctx, keys);
      ctx.stats.rejected += 1;
      const reason = group ? "group" : msg.message_type === 2 ? "bot_echo" : !allowed ? "not_allowlisted" : "no_text";
      emit(ctx.log, "info", `inbound ignored reason=${reason}`);
      continue;
    }
    const receivedAt = ctx.now();
    const token = typeof msg.context_token === "string" ? msg.context_token : "";
    const job = {
      job_id: jobId,
      from,
      text,
      context_token: token,
      received_at: new Date(receivedAt).toISOString(),
      received_at_ms: receivedAt,
      message_id: id || null,
      seq,
      order: nextOrder(ctx.dataDir),
      state: "queued",
      reply_phase: "none",
      attempts: 0,
      next_attempt_at: 0,
      expires_at: receivedAt + ctx.jobTtlMs,
      reply_client_id: null,
    };
    saveJob(ctx.dataDir, job);
    markSeen(ctx, keys);
    if (token) saveContextToken(ctx.dataDir, from, token);
    emit(ctx.log, "info", `inbound queued job=${job.job_id}`);
    kick(ctx, from);
  }
}

function isApiError(resp) {
  return (resp?.ret != null && resp.ret !== 0) || (resp?.errcode != null && resp.errcode !== 0);
}

async function pollLoop(ctx) {
  let buf = loadCursor(ctx.dataDir);
  let failures = 0;
  while (!ctx.abort.signal.aborted) {
    try {
      const resp = await getUpdates({
        baseUrl: ctx.ilinkBaseUrl,
        token: ctx.token,
        get_updates_buf: buf,
        timeoutMs: ctx.longPollTimeoutMs,
        abortSignal: ctx.abort.signal,
        fetchImpl: ctx.fetchImpl,
        routeTag: ctx.routeTag,
        botAgent: ctx.botAgent,
      });
      if (ctx.abort.signal.aborted) break;
      if (isApiError(resp)) {
        const stale = resp.errcode === -14 || resp.ret === -14;
        emit(ctx.log, "error", `getUpdates failed ret=${resp.ret ?? ""} errcode=${resp.errcode ?? ""}`);
        if (stale) {
          await sleep(ctx.sessionPauseMs, ctx.abort.signal);
          continue;
        }
        failures += 1;
        await sleep(Math.min(30_000, 200 * failures), ctx.abort.signal);
        continue;
      }
      failures = 0;
      if (typeof resp.longpolling_timeout_ms === "number" && resp.longpolling_timeout_ms > 0) {
        ctx.longPollTimeoutMs = resp.longpolling_timeout_ms;
      }
      const msgs = Array.isArray(resp.msgs) ? resp.msgs : [];
      ingest(ctx, msgs);
      if (typeof resp.get_updates_buf === "string" && resp.get_updates_buf !== "") {
        buf = resp.get_updates_buf;
        saveCursor(ctx.dataDir, buf);
      }
      if (msgs.length === 0) await sleep(ctx.emptyPollDelayMs, ctx.abort.signal);
    } catch (err) {
      if (ctx.abort.signal.aborted || err?.name === "AbortError") break;
      failures += 1;
      emit(ctx.log, "error", `getUpdates error ${err instanceof IlinkRequestError ? err.message : "network"}`);
      await sleep(Math.min(30_000, 200 * failures), ctx.abort.signal);
    }
  }
}

async function doReply(ctx, jobId, text) {
  const job = loadJob(ctx.dataDir, jobId);
  if (!job) return { status: 404, body: { error: "unknown_job" } };
  if ((job.expires_at || 0) <= ctx.now()) return { status: 410, body: { error: "expired" } };
  if (job.reply_phase === "sent" || job.state === "done") {
    return { status: 200, body: { ok: true, job_id: jobId, status: "already_sent" } };
  }
  if (job.reply_phase === "ambiguous" || job.reply_phase === "sending") {
    return { status: 409, body: { error: "ambiguous_send" } };
  }
  if (job.state !== "awaiting_reply") return { status: 409, body: { error: "job_not_ready" } };
  if (!job.context_token || !job.from) return { status: 409, body: { error: "missing_context_token" } };

  const clientId = job.reply_client_id || `eric:${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  job.reply_phase = "sending";
  job.reply_client_id = clientId;
  job.reply_text = text;
  saveJob(ctx.dataDir, job);
  try {
    await sendTextMessage({
      baseUrl: ctx.ilinkBaseUrl,
      token: ctx.token,
      fetchImpl: ctx.fetchImpl,
      routeTag: ctx.routeTag,
      botAgent: ctx.botAgent,
      timeoutMs: ctx.sendTimeoutMs,
      to: job.from,
      text,
      contextToken: job.context_token,
      clientId,
    });
    job.reply_phase = "sent";
    job.state = "done";
    job.replied_at = new Date(ctx.now()).toISOString();
    saveJob(ctx.dataDir, job);
    emit(ctx.log, "info", `reply sent job=${jobId}`);
    return { status: 200, body: { ok: true, job_id: jobId, status: "sent" } };
  } catch (err) {
    if (err instanceof IlinkRequestError && err.ambiguous) {
      job.reply_phase = "ambiguous";
      saveJob(ctx.dataDir, job);
      emit(ctx.log, "info", `reply ambiguous job=${jobId}`);
      return { status: 502, body: { error: "ambiguous_send" } };
    }
    job.reply_phase = "failed_definitive";
    saveJob(ctx.dataDir, job);
    emit(ctx.log, "info", `reply failed job=${jobId}`);
    return { status: 502, body: { error: "send_failed" } };
  }
}

function recover(ctx) {
  for (const job of listJobs(ctx.dataDir)) {
    if (job.reply_phase === "sending") {
      job.reply_phase = "ambiguous";
      saveJob(ctx.dataDir, job);
      emit(ctx.log, "warn", `reply marked ambiguous after restart job=${job.job_id}`);
    } else if (job.state === "delivering") {
      job.state = "queued";
      if (!job.next_attempt_at) job.next_attempt_at = ctx.now();
      saveJob(ctx.dataDir, job);
    }
  }
}

export async function startRelay(opts = {}) {
  const config = loadConfig(opts.env ?? process.env);
  const dataDir = opts.dataDir ?? config.dataDir;
  const log = opts.log ?? defaultLog;
  ensureLayout(dataDir);
  const allow = loadAllowlist(dataDir);
  if (allow.length === 0) throw new AllowlistEmptyError();
  const session = loadSession(dataDir);
  const token = session?.bot_token?.trim();
  if (!token) {
    const err = new Error("缺少 bot token：请先 login");
    err.code = "NO_TOKEN";
    throw err;
  }
  const ilinkBaseUrl = assertOperatorBaseUrl(opts.ilinkBaseUrl || config.ilinkBaseUrl || session.baseurl || "");
  const replyToken = ensureReplyToken(dataDir);
  const abort = new AbortController();
  const ctx = {
    dataDir,
    log,
    allow: new Set(allow),
    token,
    ilinkBaseUrl,
    fetchImpl: opts.fetchImpl ?? globalThis.fetch,
    routeTag: opts.routeTag ?? config.routeTag,
    botAgent: opts.botAgent ?? config.botAgent,
    jobTtlMs: opts.jobTtlMs ?? config.jobTtlMs,
    longPollTimeoutMs: opts.longPollTimeoutMs ?? config.longPollTimeoutMs,
    emptyPollDelayMs: opts.emptyPollDelayMs ?? config.emptyPollDelayMs,
    webhookBackoffBaseMs: opts.webhookBackoffBaseMs ?? config.webhookBackoffBaseMs,
    webhookTimeoutMs: opts.webhookTimeoutMs ?? config.webhookTimeoutMs,
    sendTimeoutMs: opts.sendTimeoutMs ?? config.sendTimeoutMs,
    sessionPauseMs: opts.sessionPauseMs ?? config.sessionPauseMs,
    now: opts.now ?? (() => Date.now()),
    abort,
    dedupe: loadDedupe(dataDir),
    active: new Set(),
    workers: [],
    inflight: new Map(),
    stats: { inbound: 0, forwarded: 0, duplicates: 0, rejected: 0 },
  };
  recover(ctx);
  const http = await startReplyServer({
    port: opts.port ?? config.port,
    getToken: () => loadReplyToken(dataDir) || replyToken,
    onReply: (jobId, text) => {
      if (!isJobId(jobId)) return Promise.resolve({ status: 404, body: { error: "unknown_job" } });
      if (ctx.inflight.has(jobId)) return ctx.inflight.get(jobId);
      let resolve;
      const gate = new Promise((r) => {
        resolve = r;
      });
      ctx.inflight.set(jobId, gate);
      doReply(ctx, jobId, text)
        .then(resolve, (err) => {
          emit(log, "error", `reply handler ${err?.name || "error"} ${err?.message || ""}`);
          resolve({ status: 500, body: { error: "internal" } });
        })
        .finally(() => {
          if (ctx.inflight.get(jobId) === gate) ctx.inflight.delete(jobId);
        });
      return gate;
    },
  });
  ctx.http = http.server;

  try {
    await notifyStart({
      baseUrl: ilinkBaseUrl,
      token,
      fetchImpl: ctx.fetchImpl,
      routeTag: ctx.routeTag,
      botAgent: ctx.botAgent,
      timeoutMs: 5_000,
    });
  } catch {
    emit(log, "warn", "notifyStart failed");
  }

  const poll = pollLoop(ctx);
  for (const job of listJobs(dataDir)) {
    if (job.state === "queued") kick(ctx, job.from);
  }
  emit(log, "info", `relay listening ${http.url}`);

  return {
    port: http.port,
    host: http.host,
    url: http.url,
    stats: ctx.stats,
    dataDir,
    async stop() {
      if (abort.signal.aborted) return;
      abort.abort();
      await Promise.allSettled([poll, ...ctx.workers]);
      await closeServer(http.server);
      await Promise.race([
        notifyStop({
          baseUrl: ilinkBaseUrl,
          token,
          fetchImpl: ctx.fetchImpl,
          routeTag: ctx.routeTag,
          botAgent: ctx.botAgent,
          timeoutMs: 400,
        }).catch(() => {}),
        sleep(500),
      ]);
    },
  };
}
