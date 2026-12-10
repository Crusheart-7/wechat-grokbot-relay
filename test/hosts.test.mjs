import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  HostRejectedError,
  isCdnHost,
  isWeixinApiHost,
  resolveRedirectBaseUrl,
  validateConfirmedBaseUrl,
} from "../src/ilink/hosts.mjs";

const mock = "http://127.0.0.1:4242";

describe("iLink host validation", () => {
  it("accepts weixin API names and rejects lookalikes and the CDN", () => {
    for (const host of ["weixin.qq.com", "a.weixin.qq.com", "ilinkai.weixin.qq.com", "A.WEIXIN.QQ.COM."]) {
      assert.equal(isWeixinApiHost(host), true, host);
    }
    for (const host of [
      "evil.example",
      "notweixin.qq.com",
      "weixin.qq.com.evil.com",
      "ilinkai.weixin.qq.com.evil.com",
      "a.weixin.qq.com.attacker.com",
      "novac2c.cdn.weixin.qq.com",
      "evil.cdn.weixin.qq.com",
      "127.0.0.1",
      "",
      "weixin.qq.com%2eevil.com",
    ]) {
      assert.equal(isWeixinApiHost(host), false, host);
    }
    assert.equal(isCdnHost("novac2c.cdn.weixin.qq.com"), true);
  });

  it("resolves a validated redirect and keeps the configured origin", () => {
    assert.equal(resolveRedirectBaseUrl("region.weixin.qq.com", mock), "https://region.weixin.qq.com");
    assert.equal(resolveRedirectBaseUrl("region.weixin.qq.com:443", mock), "https://region.weixin.qq.com");
    assert.equal(resolveRedirectBaseUrl("127.0.0.1:4242", mock), mock);
    assert.equal(resolveRedirectBaseUrl("127.0.0.1", mock), mock);
    assert.throws(() => resolveRedirectBaseUrl("evil.example", mock), HostRejectedError);
    assert.throws(() => resolveRedirectBaseUrl("https://region.weixin.qq.com", mock), HostRejectedError);
    assert.throws(() => resolveRedirectBaseUrl("region.weixin.qq.com/path", mock), HostRejectedError);
    assert.throws(() => resolveRedirectBaseUrl("user@region.weixin.qq.com", mock), HostRejectedError);
    assert.throws(() => resolveRedirectBaseUrl("novac2c.cdn.weixin.qq.com", mock), HostRejectedError);
    assert.throws(() => resolveRedirectBaseUrl("region.weixin.qq.com:8443", mock), HostRejectedError);
    assert.throws(() => resolveRedirectBaseUrl("127.0.0.1", "https://ilinkai.weixin.qq.com"), HostRejectedError);
  });

  it("accepts a confirmed baseurl only for the configured origin or https weixin API hosts", () => {
    assert.equal(validateConfirmedBaseUrl(`${mock}/`, mock), mock);
    assert.equal(validateConfirmedBaseUrl("", mock), mock);
    assert.equal(
      validateConfirmedBaseUrl("https://ilinkai.weixin.qq.com", mock),
      "https://ilinkai.weixin.qq.com",
    );
    assert.throws(() => validateConfirmedBaseUrl("https://evil.example/api", mock), HostRejectedError);
    assert.throws(() => validateConfirmedBaseUrl("http://ilinkai.weixin.qq.com", mock), HostRejectedError);
    assert.throws(
      () => validateConfirmedBaseUrl("https://novac2c.cdn.weixin.qq.com/c2c", mock),
      HostRejectedError,
    );
    assert.throws(
      () => validateConfirmedBaseUrl("https://user:pass@ilinkai.weixin.qq.com", mock),
      HostRejectedError,
    );
    assert.throws(
      () => validateConfirmedBaseUrl("https://ilinkai.weixin.qq.com.evil.com", mock),
      HostRejectedError,
    );
  });
});
