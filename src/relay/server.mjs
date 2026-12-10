import http from "node:http";
import { timingSafeEqual } from "node:crypto";

const HOST = "127.0.0.1";
const MAX_BODY = 64 * 1024;

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function bearer(req) {
  const header = req.headers.authorization || req.headers.Authorization || "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match ? match[1] : "";
}

function tokenEquals(presented, expected) {
  const a = Buffer.from(presented);
  const b = Buffer.from(expected);
  if (a.length !== b.length) {
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

export function startReplyServer({ port, getToken, onReply }) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${HOST}`);
      if (req.method === "GET" && url.pathname === "/healthz") {
        sendJson(res, 200, { ok: true, service: "eric-weixin-relay" });
        return;
      }
      if (url.pathname !== "/eric/replies") {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      if (req.method !== "POST") {
        sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }
      const expected = getToken();
      if (!expected || !tokenEquals(bearer(req), expected)) {
        sendJson(res, 401, { error: "unauthorized" });
        return;
      }
      let payload;
      try {
        payload = JSON.parse(await readBody(req));
      } catch (err) {
        sendJson(res, err.status === 413 ? 413 : 400, { error: err.status === 413 ? "too_large" : "bad_request" });
        return;
      }
      if (!payload || typeof payload.job_id !== "string" || typeof payload.text !== "string") {
        sendJson(res, 400, { error: "bad_request" });
        return;
      }
      if (!payload.text) {
        sendJson(res, 400, { error: "empty_text" });
        return;
      }
      const result = await onReply(payload.job_id, payload.text);
      sendJson(res, result.status, result.body);
    } catch {
      if (!res.headersSent) sendJson(res, 500, { error: "internal" });
    }
  });
  server.requestTimeout = 30_000;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, () => {
      const address = server.address();
      resolve({
        server,
        host: HOST,
        port: address.port,
        url: `http://${HOST}:${address.port}`,
      });
    });
  });
}

export async function closeServer(server) {
  if (typeof server.closeAllConnections === "function") server.closeAllConnections();
  if (!server.listening) return;
  await new Promise((resolve) => {
    server.close(() => resolve());
  });
}

export const REPLY_HOST = HOST;
