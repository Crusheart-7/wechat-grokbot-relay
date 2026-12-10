/**
 * Log redaction helpers.
 *
 * Adapted from @tencent-weixin/openclaw-weixin 2.4.10 src/util/redact.ts
 * Copyright (C) 2026 Tencent. MIT License. See LICENSE and NOTICE.
 */

const DEFAULT_BODY_MAX_LEN = 200;

export function truncate(value, max) {
  if (!value) return "";
  const s = String(value);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}…(len=${s.length})`;
}

export function redactToken(token, prefixLen = 6) {
  if (!token) return "(none)";
  if (token.length <= prefixLen) return `****(len=${token.length})`;
  return `${token.slice(0, prefixLen)}…(len=${token.length})`;
}

export function redactBody(body, maxLen = DEFAULT_BODY_MAX_LEN) {
  if (!body) return "(empty)";
  const redacted = String(body).replace(
    /"(context_token|bot_token|token|authorization|Authorization)"\s*:\s*"[^"]*"/g,
    '"$1":"<redacted>"',
  );
  if (redacted.length <= maxLen) return redacted;
  return `${redacted.slice(0, maxLen)}…(truncated, totalLen=${redacted.length})`;
}

export function redactUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const base = `${u.origin}${u.pathname}`;
    return u.search ? `${base}?<redacted>` : base;
  } catch {
    return truncate(rawUrl, 80);
  }
}
