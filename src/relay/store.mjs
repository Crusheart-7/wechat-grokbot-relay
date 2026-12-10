import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { registerSecret } from "../log.mjs";

const JOB_ID_RE = /^job_[a-f0-9]{32}$/;

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    // ignore races with another writer
  }
}

export function ensureLayout(dataDir) {
  for (const dir of [
    dataDir,
    path.join(dataDir, "secrets"),
    path.join(dataDir, "jobs"),
    path.join(dataDir, "logs"),
  ]) {
    ensureDir(dir);
  }
}

export function writeSecret(file, contents) {
  ensureDir(path.dirname(file));
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  const data = Buffer.isBuffer(contents) ? contents : Buffer.from(String(contents));
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC, 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
}

export function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

export function readJson(file) {
  const text = readText(file);
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function secretsDir(dataDir) {
  return path.join(dataDir, "secrets");
}

export function sessionPath(dataDir) {
  return path.join(secretsDir(dataDir), "bot_session.json");
}

export function saveSession(dataDir, session) {
  ensureLayout(dataDir);
  if (session?.bot_token) registerSecret(session.bot_token);
  writeSecret(sessionPath(dataDir), `${JSON.stringify(session, null, 2)}\n`);
  const owner = typeof session?.ilink_user_id === "string" ? session.ilink_user_id.trim() : "";
  writeSecret(
    path.join(dataDir, "allowlist.json"),
    `${JSON.stringify({ owners: owner ? [owner] : [] }, null, 2)}\n`,
  );
}

export function loadSession(dataDir) {
  const session = readJson(sessionPath(dataDir));
  if (session?.bot_token) registerSecret(session.bot_token);
  return session;
}

export function loadAllowlist(dataDir) {
  const file = readJson(path.join(dataDir, "allowlist.json"));
  if (file && Array.isArray(file.owners)) {
    return file.owners.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim());
  }
  const session = loadSession(dataDir);
  const owner = session?.ilink_user_id;
  return typeof owner === "string" && owner.trim() ? [owner.trim()] : [];
}

export function cursorPath(dataDir) {
  return path.join(dataDir, "cursor.json");
}

export function loadCursor(dataDir) {
  const data = readJson(cursorPath(dataDir));
  return typeof data?.get_updates_buf === "string" ? data.get_updates_buf : "";
}

export function saveCursor(dataDir, buf) {
  ensureLayout(dataDir);
  writeSecret(cursorPath(dataDir), `${JSON.stringify({ get_updates_buf: buf })}\n`);
}

export function loadDedupe(dataDir) {
  const data = readJson(path.join(dataDir, "dedupe.json"));
  const map = new Map();
  const entries = data?.entries && typeof data.entries === "object" ? data.entries : {};
  for (const [key, seenAt] of Object.entries(entries)) {
    if (typeof key === "string" && Number.isFinite(seenAt)) map.set(key, seenAt);
  }
  return map;
}

export function saveDedupe(dataDir, map) {
  const entries = Object.fromEntries(map);
  writeSecret(path.join(dataDir, "dedupe.json"), `${JSON.stringify({ entries })}\n`);
}

export function rememberDedupe(map, key, now) {
  map.set(key, now);
  const cap = 5000;
  if (map.size <= cap) return;
  const ordered = [...map.entries()].sort((a, b) => a[1] - b[1]);
  while (map.size > cap && ordered.length) {
    map.delete(ordered.shift()[0]);
  }
}

export function contextTokenPath(dataDir) {
  return path.join(secretsDir(dataDir), "context_tokens.json");
}

export function loadContextTokens(dataDir) {
  const data = readJson(contextTokenPath(dataDir));
  const tokens = data?.tokens && typeof data.tokens === "object" ? data.tokens : {};
  const out = {};
  for (const [user, token] of Object.entries(tokens)) {
    if (typeof user === "string" && typeof token === "string" && token) {
      out[user] = token;
      registerSecret(token);
    }
  }
  return out;
}

export function saveContextToken(dataDir, userId, token) {
  if (!userId || !token) return;
  const tokens = loadContextTokens(dataDir);
  tokens[userId] = token;
  registerSecret(token);
  ensureLayout(dataDir);
  writeSecret(contextTokenPath(dataDir), `${JSON.stringify({ tokens }, null, 2)}\n`);
}

export function jobIdForKey(key) {
  return `job_${crypto.createHash("sha256").update(String(key)).digest("hex").slice(0, 32)}`;
}

export function isJobId(id) {
  return typeof id === "string" && JOB_ID_RE.test(id);
}

export function jobPath(dataDir, jobId) {
  if (!isJobId(jobId)) throw new Error("非法 job_id");
  return path.join(dataDir, "jobs", `${jobId}.json`);
}

export function saveJob(dataDir, job) {
  ensureLayout(dataDir);
  if (job.context_token) registerSecret(job.context_token);
  writeSecret(jobPath(dataDir, job.job_id), `${JSON.stringify(job, null, 2)}\n`);
}

export function loadJob(dataDir, jobId) {
  if (!isJobId(jobId)) return null;
  const job = readJson(jobPath(dataDir, jobId));
  if (!job || job.job_id !== jobId) return null;
  if (job.context_token) registerSecret(job.context_token);
  return job;
}

export function listJobs(dataDir) {
  const dir = path.join(dataDir, "jobs");
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const jobs = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const job = readJson(path.join(dir, name));
    if (job?.job_id) jobs.push(job);
  }
  return jobs;
}

function metaPath(dataDir) {
  return path.join(dataDir, "meta.json");
}

export function nextOrder(dataDir) {
  const meta = readJson(metaPath(dataDir)) ?? {};
  const next = Number.isInteger(meta.next_order) ? meta.next_order + 1 : 1;
  writeSecret(metaPath(dataDir), `${JSON.stringify({ next_order: next })}\n`);
  return next;
}

export function replyTokenPath(dataDir) {
  return path.join(secretsDir(dataDir), "reply_token");
}

export function ensureReplyToken(dataDir) {
  ensureLayout(dataDir);
  const existing = readText(replyTokenPath(dataDir));
  if (existing && existing.trim()) {
    const token = existing.trim();
    registerSecret(token);
    try {
      fs.chmodSync(replyTokenPath(dataDir), 0o600);
    } catch {
      // best effort
    }
    return token;
  }
  const token = crypto.randomBytes(32).toString("hex");
  writeSecret(replyTokenPath(dataDir), `${token}\n`);
  registerSecret(token);
  return token;
}

export function loadReplyToken(dataDir) {
  const text = readText(replyTokenPath(dataDir));
  if (!text || !text.trim()) return null;
  const token = text.trim();
  registerSecret(token);
  return token;
}

export function webhookPath(dataDir) {
  return path.join(secretsDir(dataDir), "eric_webhook.json");
}

export function loadWebhook(dataDir) {
  const data = readJson(webhookPath(dataDir));
  if (!data || typeof data.url !== "string" || typeof data.key !== "string") return null;
  const url = data.url.trim();
  const key = data.key.trim();
  if (!url || !key) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  } catch {
    return null;
  }
  try {
    fs.chmodSync(webhookPath(dataDir), 0o600);
  } catch {
    // the operator may be editing the file
  }
  registerSecret(key);
  return { url, key };
}

export function writeLoginQr(dataDir, png) {
  ensureLayout(dataDir);
  writeSecret(path.join(dataDir, "login-qr.png"), png);
}

export function localTokenList(dataDir) {
  const session = loadSession(dataDir);
  const token = session?.bot_token?.trim();
  return token ? [token] : [];
}
