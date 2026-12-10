import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

export function tempDataDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "eric-relay-"));
}

export function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function waitFor(fn, { timeout = 4000, interval = 15 } = {}) {
  const start = Date.now();
  let last;
  for (;;) {
    try {
      last = await fn();
      if (last) return last;
    } catch (err) {
      last = err;
    }
    if (Date.now() - start > timeout) {
      throw new Error(`timed out after ${timeout}ms`);
    }
    await delay(interval);
  }
}

function readReq(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

export async function startIlinkMock() {
  const queue = [];
  const waiters = [];
  const updates = [];
  const sends = [];
  const others = [];
  let sendMode = "ok";
  let sendWait = null;

  function pushUpdate(payload) {
    queue.push(payload);
    const waiter = waiters.shift();
    if (waiter) waiter();
  }

  function clientGone(req) {
    return Boolean(req.aborted || req.socket?.destroyed);
  }

  async function take(req) {
    while (queue.length === 0) {
      if (clientGone(req)) return null;
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          const idx = waiters.indexOf(finish);
          if (idx >= 0) waiters.splice(idx, 1);
          req.off("aborted", finish);
          req.socket?.off("close", finish);
          resolve();
        };
        waiters.push(finish);
        req.on("aborted", finish);
        req.socket?.on("close", finish);
      });
    }
    if (clientGone(req)) return null;
    return queue.shift();
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const raw = await readReq(req);
    let body = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = raw;
      }
    }
    const rec = {
      method: req.method,
      pathname: url.pathname,
      headers: req.headers,
      body,
      raw,
    };
    try {
      if (url.pathname.endsWith("/getupdates")) {
        updates.push(rec);
        const next = await take(req);
        if (!next || clientGone(req)) {
          if (!res.writableEnded) res.end();
          return;
        }
        const text = typeof next.raw === "string" ? next.raw : JSON.stringify(next);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(text);
        return;
      }
      if (url.pathname.endsWith("/sendmessage")) {
        sends.push(rec);
        if (sendMode === "hang") return;
        if (sendWait) await sendWait;
        if (req.aborted || req.socket?.destroyed) return;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ret: 0, message_id: "555" }));
        return;
      }
      others.push(rec);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ret: 0 }));
    } catch {
      if (!res.writableEnded) res.end();
    }
  });
  server.requestTimeout = 0;
  const baseUrl = await listen(server);
  return {
    baseUrl,
    updates,
    sends,
    others,
    pushUpdate,
    setSendMode(mode) {
      sendMode = mode;
    },
    holdSends() {
      let release;
      sendWait = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        release();
        sendWait = null;
      };
    },
    async close() {
      while (waiters.length) waiters.shift()();
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export async function startWebhookMock(handler) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const raw = await readReq(req);
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    calls.push({ headers: req.headers, body, at: Date.now() });
    const result = await handler(body, calls.length);
    const status = typeof result === "number" ? result : result.status;
    if (!res.destroyed) {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: status === 200 }));
    }
  });
  const baseUrl = await listen(server);
  return {
    baseUrl,
    url: `${baseUrl}/hook`,
    calls,
    async close() {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

export function writeWebhook(dataDir, url, key) {
  const file = path.join(dataDir, "secrets", "eric_webhook.json");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${JSON.stringify({ url, key }, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

export function modeOf(file) {
  return fs.statSync(file).mode & 0o777;
}

export async function postJson(url, { token, body }) {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json };
}

export function ownerMessage({ id, text, token, from, seq }) {
  return {
    message_id: id,
    seq,
    from_user_id: from,
    message_type: 1,
    message_state: 2,
    context_token: token,
    item_list: [{ type: 1, text_item: { text } }],
  };
}
