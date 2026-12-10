/**
 * iLink Bot HTTP client (JSON over HTTP).
 *
 * Portions derived from @tencent-weixin/openclaw-weixin 2.4.10 src/api/api.ts
 * Copyright (C) 2026 Tencent. MIT License. See LICENSE and NOTICE.
 *
 * Differences from the plugin: no OpenClaw SDK, base URL and fetch are
 * explicit, bot_agent defaults to EricRelay/<version>, and CDN hosts are refused.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { assertNotCdn } from "./hosts.mjs";
import { redactBody, redactUrl } from "./redact.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(here, "..", "..", "package.json"), "utf8"));

export const CHANNEL_VERSION = pkg.version ?? "0.0.0";
export const ILINK_APP_ID = pkg.ilink_appid ?? "bot";
export const DEFAULT_BOT_AGENT = `EricRelay/${CHANNEL_VERSION}`;

const BOT_AGENT_MAX_LEN = 256;
const LOSSLESS_ID_FIELDS = new Set(["message_id", "msg_id", "svr_id"]);

export function buildClientVersion(version) {
  const parts = String(version)
    .split(".")
    .map((p) => parseInt(p, 10));
  const major = parts[0] || 0;
  const minor = parts[1] || 0;
  const patch = parts[2] || 0;
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff);
}

export const ILINK_APP_CLIENT_VERSION = buildClientVersion(CHANNEL_VERSION);

/**
 * Sanitize a UA-style bot_agent. Invalid tokens are dropped.
 * Empty input falls back to EricRelay/<version>.
 */
export function sanitizeBotAgent(raw, fallback = DEFAULT_BOT_AGENT) {
  if (!raw || typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (!trimmed) return fallback;

  const productRe = /^[A-Za-z0-9_.-]{1,32}\/[A-Za-z0-9_.+-]{1,32}$/;
  const commentCharRe = /^[\x20-\x27\x2A-\x7E]{1,64}$/;

  const rawTokens = trimmed.split(/\s+/);
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    const tok = rawTokens[i];
    if (tok.startsWith("(") && !tok.endsWith(")")) {
      let acc = tok;
      while (i + 1 < rawTokens.length && !acc.endsWith(")")) {
        i += 1;
        acc += ` ${rawTokens[i]}`;
      }
      tokens.push(acc);
    } else {
      tokens.push(tok);
    }
  }

  const accepted = [];
  let pendingProduct = null;
  for (const tok of tokens) {
    if (tok.startsWith("(") && tok.endsWith(")")) {
      const inner = tok.slice(1, -1);
      if (pendingProduct && commentCharRe.test(inner)) {
        accepted.push(`${pendingProduct} (${inner})`);
        pendingProduct = null;
      } else if (pendingProduct) {
        accepted.push(pendingProduct);
        pendingProduct = null;
      }
      continue;
    }
    if (pendingProduct) {
      accepted.push(pendingProduct);
      pendingProduct = null;
    }
    if (productRe.test(tok)) pendingProduct = tok;
  }
  if (pendingProduct) accepted.push(pendingProduct);
  if (accepted.length === 0) return fallback;

  const joined = accepted.join(" ");
  if (Buffer.byteLength(joined, "utf8") <= BOT_AGENT_MAX_LEN) return joined;

  const truncated = [];
  let len = 0;
  for (const token of accepted) {
    const add = (truncated.length === 0 ? 0 : 1) + Buffer.byteLength(token, "utf8");
    if (len + add > BOT_AGENT_MAX_LEN) break;
    truncated.push(token);
    len += add;
  }
  return truncated.length > 0 ? truncated.join(" ") : fallback;
}

export function buildBaseInfo(botAgent) {
  return {
    channel_version: CHANNEL_VERSION,
    bot_agent: sanitizeBotAgent(botAgent),
  };
}

export function randomWechatUin() {
  const uint32 = crypto.randomBytes(4).readUInt32BE(0);
  return Buffer.from(String(uint32), "utf8").toString("base64");
}

export function buildCommonHeaders(routeTag) {
  const headers = {
    "iLink-App-Id": ILINK_APP_ID,
    "iLink-App-ClientVersion": String(ILINK_APP_CLIENT_VERSION),
  };
  if (routeTag) headers.SKRouteTag = String(routeTag);
  return headers;
}

export function buildPostHeaders(opts) {
  const headers = {
    "Content-Type": "application/json",
    AuthorizationType: "ilink_bot_token",
    "X-WECHAT-UIN": randomWechatUin(),
    ...buildCommonHeaders(opts.routeTag),
  };
  if (opts.token?.trim()) headers.Authorization = `Bearer ${opts.token.trim()}`;
  return headers;
}

export class IlinkRequestError extends Error {
  constructor(message, { ambiguous = false, status, cause } = {}) {
    super(message);
    this.name = "IlinkRequestError";
    this.ambiguous = ambiguous;
    this.status = status;
    if (cause) this.cause = cause;
  }
}

export function isAbortError(err) {
  if (!err) return false;
  const name = err.name;
  return name === "AbortError" || name === "TimeoutError" || err.code === "ABORT_ERR" || err.code === 23;
}

export function classifyFetchError(err) {
  if (isAbortError(err)) return { type: "timeout", description: "request timeout" };
  const cause = err?.cause;
  const causeCode = cause?.code ?? "";
  const causeStr = `${String(cause ?? err ?? "")} ${String(causeCode)}`;
  if (/ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(causeStr)) {
    return { type: "dns", description: "DNS resolution failed", code: causeCode || undefined };
  }
  if (/ECONNREFUSED/i.test(causeStr)) {
    return { type: "tcp", description: "TCP connection refused", code: causeCode || undefined };
  }
  if (/UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH/i.test(causeStr)) {
    return { type: "tcp", description: "TCP connection timeout or unreachable", code: causeCode || undefined };
  }
  if (/UND_ERR_SOCKET|SSL|TLS|CERT|UNABLE_TO_VERIFY|DEPTH_ZERO/i.test(causeStr)) {
    return { type: "tls", description: "TLS handshake error", code: causeCode || undefined };
  }
  return { type: "unknown", description: "network request failed" };
}

function endpointUrl(baseUrl, endpoint) {
  const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const url = new URL(endpoint, base);
  assertNotCdn(url);
  return url;
}

function combineSignals(timeoutMs, external) {
  const signals = [];
  if (timeoutMs != null && timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs));
  if (external) signals.push(external);
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  return AbortSignal.any(signals);
}

async function readOkText(res, label) {
  const rawText = await res.text();
  if (!res.ok || (res.status >= 300 && res.status < 400)) {
    const ambiguous = res.status >= 500 || res.status === 408 || res.status === 429;
    throw new IlinkRequestError(`${label} http ${res.status}`, {
      ambiguous,
      status: res.status,
    });
  }
  return rawText;
}

export async function apiGetFetch(params) {
  const url = endpointUrl(params.baseUrl, params.endpoint);
  const headers = buildCommonHeaders(params.routeTag);
  const signal = combineSignals(params.timeoutMs, params.abortSignal);
  try {
    const res = await params.fetchImpl(url.toString(), {
      method: "GET",
      headers,
      redirect: "manual",
      signal,
    });
    return await readOkText(res, params.label);
  } catch (err) {
    if (err instanceof IlinkRequestError) throw err;
    const ambiguous = true;
    throw new IlinkRequestError(`${params.label} ${classifyFetchError(err).type} ${redactUrl(url.toString())}`, {
      ambiguous,
      cause: err,
    });
  }
}

export async function apiPostFetch(params) {
  const url = endpointUrl(params.baseUrl, params.endpoint);
  const headers = buildPostHeaders({ token: params.token, routeTag: params.routeTag });
  const signal = combineSignals(params.timeoutMs, params.abortSignal);
  try {
    const res = await params.fetchImpl(url.toString(), {
      method: "POST",
      headers,
      body: params.body,
      redirect: "manual",
      signal,
    });
    return await readOkText(res, params.label);
  } catch (err) {
    if (err instanceof IlinkRequestError) throw err;
    throw new IlinkRequestError(`${params.label} ${classifyFetchError(err).type} ${redactUrl(url.toString())}`, {
      ambiguous: true,
      cause: err,
    });
  }
}

/**
 * Quote uint64 ids before JSON.parse. Only real object keys are rewritten,
 * never numbers that appear inside strings.
 */
export function parseWeixinApiJson(rawText) {
  let output = "";
  let index = 0;
  while (index < rawText.length) {
    if (rawText[index] !== '"') {
      output += rawText[index++];
      continue;
    }
    const stringStart = index;
    index += 1;
    let escaped = false;
    while (index < rawText.length) {
      const char = rawText[index++];
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') break;
    }
    const stringToken = rawText.slice(stringStart, index);
    output += stringToken;

    let cursor = index;
    while (/\s/.test(rawText[cursor] ?? "")) cursor += 1;
    if (rawText[cursor] !== ":") continue;

    let key;
    try {
      key = JSON.parse(stringToken);
    } catch {
      continue;
    }
    if (typeof key !== "string" || !LOSSLESS_ID_FIELDS.has(key)) continue;

    output += rawText.slice(index, cursor + 1);
    cursor += 1;
    while (/\s/.test(rawText[cursor] ?? "")) output += rawText[cursor++];
    const numberStart = cursor;
    if (rawText[cursor] === "-") cursor += 1;
    while (/\d/.test(rawText[cursor] ?? "")) cursor += 1;
    if (cursor > numberStart && !(cursor === numberStart + 1 && rawText[numberStart] === "-")) {
      output += `"${rawText.slice(numberStart, cursor)}"`;
      index = cursor;
    } else {
      index = numberStart;
    }
  }
  return JSON.parse(output);
}

export async function getUpdates(params) {
  const timeout = params.timeoutMs ?? 35_000;
  const body = JSON.stringify({
    get_updates_buf: params.get_updates_buf ?? "",
    base_info: buildBaseInfo(params.botAgent),
  });
  try {
    const rawText = await apiPostFetch({
      baseUrl: params.baseUrl,
      endpoint: "ilink/bot/getupdates",
      body,
      token: params.token,
      timeoutMs: timeout,
      label: "getUpdates",
      abortSignal: params.abortSignal,
      fetchImpl: params.fetchImpl,
      routeTag: params.routeTag,
    });
    return parseWeixinApiJson(rawText);
  } catch (err) {
    if (params.abortSignal?.aborted) {
      const abort = new Error("aborted");
      abort.name = "AbortError";
      throw abort;
    }
    if (isAbortError(err) || (err instanceof IlinkRequestError && isAbortError(err.cause))) {
      return { ret: 0, msgs: [], get_updates_buf: params.get_updates_buf ?? "" };
    }
    throw err;
  }
}

export async function sendMessage(params) {
  const body = JSON.stringify({
    ...params.body,
    base_info: buildBaseInfo(params.botAgent),
  });
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/sendmessage",
    body,
    token: params.token,
    timeoutMs: params.timeoutMs ?? 15_000,
    label: "sendMessage",
    abortSignal: params.abortSignal,
    fetchImpl: params.fetchImpl,
    routeTag: params.routeTag,
  });
  let resp;
  try {
    resp = parseWeixinApiJson(rawText);
  } catch (err) {
    throw new IlinkRequestError("sendMessage 响应无法解析", { ambiguous: true, cause: err });
  }
  if (!rawText.trim()) {
    throw new IlinkRequestError("sendMessage 空响应", { ambiguous: true });
  }
  if (resp.ret != null && resp.ret !== 0) {
    throw new IlinkRequestError(`sendMessage ret=${resp.ret}`, { ambiguous: false, status: 200 });
  }
  return resp;
}

export function buildTextSendBody({ to, text, contextToken, clientId }) {
  return {
    msg: {
      from_user_id: "",
      to_user_id: to,
      client_id: clientId,
      message_type: 2,
      message_state: 2,
      context_token: contextToken,
      item_list: [{ type: 1, text_item: { text } }],
    },
  };
}

export async function sendTextMessage(params) {
  return sendMessage({
    ...params,
    body: buildTextSendBody(params),
  });
}

export async function fetchBotQrCode(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(params.botType || "3")}`,
    body: JSON.stringify({ local_token_list: params.localTokenList ?? [] }),
    timeoutMs: params.timeoutMs ?? 15_000,
    label: "fetchQRCode",
    fetchImpl: params.fetchImpl,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export async function fetchQrStatus(params) {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(params.qrcode)}`;
  if (params.verifyCode) endpoint += `&verify_code=${encodeURIComponent(params.verifyCode)}`;
  try {
    const rawText = await apiGetFetch({
      baseUrl: params.baseUrl,
      endpoint,
      timeoutMs: params.timeoutMs ?? 35_000,
      label: "pollQRStatus",
      fetchImpl: params.fetchImpl,
      routeTag: params.routeTag,
      abortSignal: params.abortSignal,
    });
    return JSON.parse(rawText);
  } catch (err) {
    if (params.abortSignal?.aborted) throw err;
    return { status: "wait" };
  }
}

export async function notifyStart(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/msg/notifystart",
    body: JSON.stringify({ base_info: buildBaseInfo(params.botAgent) }),
    token: params.token,
    timeoutMs: params.timeoutMs ?? 10_000,
    label: "notifyStart",
    fetchImpl: params.fetchImpl,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export async function notifyStop(params) {
  const rawText = await apiPostFetch({
    baseUrl: params.baseUrl,
    endpoint: "ilink/bot/msg/notifystop",
    body: JSON.stringify({ base_info: buildBaseInfo(params.botAgent) }),
    token: params.token,
    timeoutMs: params.timeoutMs ?? 5_000,
    label: "notifyStop",
    fetchImpl: params.fetchImpl,
    routeTag: params.routeTag,
  });
  return JSON.parse(rawText);
}

export function safeErrorSummary(err) {
  if (!err) return "unknown";
  if (err instanceof IlinkRequestError) return redactBody(err.message, 160);
  return redactBody(err.message || String(err), 160);
}
