/**
 * Host checks for iLink redirect_host / baseurl.
 * API redirects may move only to weixin.qq.com names. The WeChat CDN is refused.
 * The operator-configured base (a local mock in tests, or the real API in
 * production) is allowed as well, including http and a non-default port.
 */

export class HostRejectedError extends Error {
  constructor(message, host = "") {
    super(message);
    this.name = "HostRejectedError";
    this.code = "HOST_REJECTED";
    this.host = host;
  }
}

export function normalizeHostname(host) {
  if (typeof host !== "string") return "";
  let h = host.trim().toLowerCase();
  if (h.endsWith(".")) h = h.slice(0, -1);
  return h;
}

export function isCdnHost(hostname) {
  const h = normalizeHostname(hostname);
  return h === "novac2c.cdn.weixin.qq.com" || h.endsWith(".cdn.weixin.qq.com");
}

export function isWeixinDnsName(hostname) {
  const h = normalizeHostname(hostname);
  if (!h || h.includes("..")) return false;
  if (!/^[a-z0-9.-]+$/.test(h)) return false;
  const labels = h.split(".");
  if (labels.some((label) => !label || label.startsWith("-") || label.endsWith("-"))) return false;
  return h === "weixin.qq.com" || h.endsWith(".weixin.qq.com");
}

/** API hosts under *.weixin.qq.com, never the CDN. */
export function isWeixinApiHost(hostname) {
  return isWeixinDnsName(hostname) && !isCdnHost(hostname);
}

export function assertNotCdn(url) {
  const u = typeof url === "string" ? new URL(url) : url;
  if (isCdnHost(u.hostname)) {
    throw new HostRejectedError(`refusing to contact WeChat CDN host ${u.hostname}`, u.hostname);
  }
}

export function assertOperatorBaseUrl(baseUrl) {
  if (!baseUrl || typeof baseUrl !== "string") {
    throw new HostRejectedError("ILINK_BASE_URL 未设置");
  }
  let u;
  try {
    u = new URL(baseUrl);
  } catch {
    throw new HostRejectedError("ILINK_BASE_URL 不是合法 URL");
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new HostRejectedError("ILINK_BASE_URL 仅支持 http 或 https", u.hostname);
  }
  if (u.username || u.password) {
    throw new HostRejectedError("ILINK_BASE_URL 不能包含用户信息", u.host);
  }
  if (u.search || u.hash) {
    throw new HostRejectedError("ILINK_BASE_URL 不能包含 query 或 hash", u.host);
  }
  assertNotCdn(u);
  const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
  return `${u.origin}${path}`;
}

/**
 * redirect_host is a bare host, optionally with a port. Scheme, userinfo,
 * path, and query are rejected so they cannot smuggle a different origin.
 */
export function parseRedirectHost(redirectHost) {
  if (typeof redirectHost !== "string") {
    throw new HostRejectedError("redirect_host 缺失");
  }
  const raw = redirectHost.trim();
  if (!raw || raw.includes("://") || /[\s/?#@\\]/.test(raw)) {
    throw new HostRejectedError("redirect_host 必须是裸主机名", raw);
  }
  let host = raw;
  let port = "";
  if (raw.startsWith("[")) {
    throw new HostRejectedError("不接受 IPv6 redirect_host", raw);
  }
  const colon = raw.lastIndexOf(":");
  if (colon !== -1) {
    host = raw.slice(0, colon);
    port = raw.slice(colon + 1);
    if (!/^\d+$/.test(port)) {
      throw new HostRejectedError("redirect_host 端口非法", raw);
    }
    const n = Number(port);
    if (n < 1 || n > 65535) throw new HostRejectedError("redirect_host 端口非法", raw);
  }
  host = normalizeHostname(host);
  if (!host || !/^[a-z0-9.-]+$/.test(host)) {
    throw new HostRejectedError("redirect_host 主机名非法", raw);
  }
  return { host, port, raw };
}

export function resolveRedirectBaseUrl(redirectHost, configuredBaseUrl) {
  const parsed = parseRedirectHost(redirectHost);
  const configured = new URL(assertOperatorBaseUrl(configuredBaseUrl));
  const configuredHost = normalizeHostname(configured.hostname);
  const sameHost = parsed.host === configuredHost;
  if (sameHost && (parsed.port === "" || parsed.port === configured.port)) {
    return assertOperatorBaseUrl(configuredBaseUrl);
  }
  if (isCdnHost(parsed.host)) {
    throw new HostRejectedError(`拒绝跳转到 CDN ${parsed.host}`, parsed.host);
  }
  if (!isWeixinApiHost(parsed.host)) {
    throw new HostRejectedError(`redirect_host ${parsed.host} 不在 *.weixin.qq.com`, parsed.host);
  }
  if (parsed.port && parsed.port !== "443") {
    throw new HostRejectedError("微信 redirect_host 只能使用 443 端口", parsed.host);
  }
  return `https://${parsed.host}`;
}

export function validateConfirmedBaseUrl(baseurl, configuredBaseUrl) {
  const configured = assertOperatorBaseUrl(configuredBaseUrl);
  if (baseurl == null || baseurl === "") return configured;
  let u;
  try {
    u = new URL(baseurl);
  } catch {
    throw new HostRejectedError("baseurl 不是合法 URL", String(baseurl));
  }
  if (u.username || u.password) {
    throw new HostRejectedError("baseurl 不能包含用户信息", u.host);
  }
  if (u.search || u.hash) {
    throw new HostRejectedError("baseurl 不能包含 query 或 hash", u.host);
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") {
    throw new HostRejectedError("baseurl 协议不被接受", u.hostname);
  }
  assertNotCdn(u);
  const path = u.pathname === "/" ? "" : u.pathname.replace(/\/$/, "");
  const normalized = `${u.origin}${path}`;
  if (normalized === configured) return configured;
  if (u.protocol !== "https:") {
    throw new HostRejectedError("非配置的 baseurl 必须是 https", u.hostname);
  }
  if (!isWeixinApiHost(u.hostname)) {
    throw new HostRejectedError(`baseurl 主机 ${u.hostname} 不在 *.weixin.qq.com`, u.hostname);
  }
  return normalized;
}
