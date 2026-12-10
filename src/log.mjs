import fs from "node:fs";
import path from "node:path";

const secrets = new Set();
let stream = null;
let logFile = null;
let maxBytes = 1024 * 1024;

export function registerSecret(value) {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  if (trimmed.length < 8) return;
  secrets.add(trimmed);
}

export function formatLine(level, message) {
  let line = String(message);
  const values = [...secrets].sort((a, b) => b.length - a.length);
  for (const secret of values) {
    if (line.includes(secret)) line = line.split(secret).join("<redacted>");
  }
  line = line.replace(/Bearer\s+\S+/gi, "Bearer <redacted>");
  line = line.replace(
    /"(context_token|bot_token|token|authorization|Authorization|key)"\s*:\s*"[^"]*"/g,
    '"$1":"<redacted>"',
  );
  return `${new Date().toISOString()} ${level} ${line}`;
}

function reopen() {
  if (!logFile) return;
  fs.mkdirSync(path.dirname(logFile), { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(path.dirname(logFile), 0o700);
  } catch {
    // directory may be replaced concurrently; the next write will surface it
  }
  stream = fs.createWriteStream(logFile, { flags: "a", mode: 0o600 });
}

export function rotateLogIfNeeded(file = logFile, limit = maxBytes) {
  if (!file) return false;
  let size = 0;
  try {
    size = fs.statSync(file).size;
  } catch {
    return false;
  }
  if (size <= limit) return false;
  if (stream) {
    stream.end();
    stream = null;
  }
  const backup = `${file}.1`;
  fs.rmSync(backup, { force: true });
  fs.renameSync(file, backup);
  if (file === logFile) reopen();
  return true;
}

export function initLog(file, options = {}) {
  logFile = file || null;
  maxBytes = options.maxBytes ?? Number(process.env.LOG_MAX_BYTES || 1024 * 1024);
  if (stream) {
    stream.end();
    stream = null;
  }
  if (logFile) reopen();
}

export function log(level, message) {
  const line = `${formatLine(level, message)}\n`;
  if (logFile) {
    try {
      rotateLogIfNeeded();
    } catch {
      // keep the process alive if rotation races with the shell
    }
    if (!stream) reopen();
    stream.write(line);
    return;
  }
  process.stderr.write(line);
}
