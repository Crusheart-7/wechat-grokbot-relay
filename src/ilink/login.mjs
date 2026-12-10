/**
 * QR login state machine.
 *
 * Adapted from @tencent-weixin/openclaw-weixin 2.4.10 src/auth/login-qr.ts
 * Copyright (C) 2026 Tencent. MIT License. See LICENSE and NOTICE.
 *
 * The fixed production host is gone: polling starts at the configured base URL.
 * redirect_host and the confirmed baseurl are accepted only after host checks.
 * The QR image is rendered locally; qrcode_img_content is never fetched.
 */

import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";

import { fetchBotQrCode, fetchQrStatus } from "./api.mjs";
import { HostRejectedError, assertOperatorBaseUrl, resolveRedirectBaseUrl, validateConfirmedBaseUrl } from "./hosts.mjs";
import { encodeQrPng, renderQrAscii } from "../qr/qrcode.mjs";
import { log as defaultLog } from "../log.mjs";
import { localTokenList, saveSession, writeLoginQr } from "../relay/store.mjs";

const MAX_QR_REFRESH = 3;

async function defaultReadVerifyCode(prompt) {
  const rl = readline.createInterface({ input, output });
  try {
    const answer = await rl.question(prompt);
    return answer.trim();
  } finally {
    rl.close();
  }
}

function emit(log, level, message) {
  (log ?? defaultLog)(level, message);
}

function showQr(stdout, content) {
  const rendered = renderQrAscii(content);
  const png = encodeQrPng(content).png;
  stdout.write("用手机微信扫描以下二维码，以继续连接：\n");
  stdout.write(`${rendered.ascii}\n`);
  stdout.write("若二维码未能显示或无法使用，你可以访问以下链接以继续：\n");
  stdout.write(`${content}\n`);
  return png;
}

export async function runLogin(opts) {
  const log = opts.log;
  const stdout = opts.stdout ?? output;
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const baseUrl = assertOperatorBaseUrl(opts.ilinkBaseUrl);
  const dataDir = opts.dataDir;
  const botType = opts.botType || "3";
  const readVerifyCode = opts.readVerifyCode ?? defaultReadVerifyCode;
  const timeoutMs = opts.timeoutMs ?? 480_000;
  const pollIntervalMs = opts.pollIntervalMs ?? 1000;
  const qrTimeoutMs = opts.qrTimeoutMs ?? 35_000;
  const routeTag = opts.routeTag || "";
  const deadline = Date.now() + timeoutMs;

  let qr = await fetchBotQrCode({
    baseUrl,
    botType,
    localTokenList: opts.localTokenList ?? localTokenList(dataDir),
    fetchImpl,
    routeTag,
    timeoutMs: 15_000,
  });
  if (!qr?.qrcode || !qr?.qrcode_img_content) {
    throw new Error("登录失败：服务器没有返回二维码");
  }
  const png = showQr(stdout, qr.qrcode_img_content);
  writeLoginQr(dataDir, png);
  emit(log, "info", "login qr rendered offline");

  let currentBase = baseUrl;
  let pendingVerifyCode;
  let scannedPrinted = false;
  let refreshCount = 0;

  while (Date.now() < deadline) {
    const status = await fetchQrStatus({
      baseUrl: currentBase,
      qrcode: qr.qrcode,
      verifyCode: pendingVerifyCode,
      fetchImpl,
      routeTag,
      timeoutMs: qrTimeoutMs,
      abortSignal: opts.abortSignal,
    });
    if (opts.abortSignal?.aborted) throw new Error("登录已取消");
    emit(log, "info", `login status=${status?.status || "unknown"}`);

    switch (status?.status) {
      case "wait":
        break;
      case "scaned":
        if (pendingVerifyCode) pendingVerifyCode = undefined;
        if (!scannedPrinted) {
          stdout.write("\n正在验证\n");
          scannedPrinted = true;
        }
        break;
      case "need_verifycode": {
        const prompt = pendingVerifyCode
          ? "你输入的数字不匹配，请重新输入："
          : "输入手机微信显示的数字，以继续连接：";
        pendingVerifyCode = (await readVerifyCode(prompt)).trim();
        continue;
      }
      case "scaned_but_redirect": {
        const redirectHost = status.redirect_host;
        if (!redirectHost) {
          emit(log, "warn", "scaned_but_redirect 缺少 redirect_host");
          break;
        }
        try {
          const next = resolveRedirectBaseUrl(redirectHost, baseUrl);
          if (next !== currentBase) {
            currentBase = next;
            emit(log, "info", "login polling host switched after validation");
          }
        } catch (err) {
          if (err instanceof HostRejectedError) {
            emit(log, "warn", `redirect rejected reason=host host=${err.host || "invalid"}`);
            break;
          }
          throw err;
        }
        break;
      }
      case "expired":
      case "verify_code_blocked": {
        refreshCount += 1;
        pendingVerifyCode = undefined;
        if (refreshCount > MAX_QR_REFRESH) {
          throw new Error(
            status.status === "verify_code_blocked"
              ? "多次输入错误，连接流程已停止。请稍后再试。"
              : "二维码多次失效，连接流程已停止。请稍后再试。",
          );
        }
        stdout.write(
          status.status === "verify_code_blocked"
            ? "\n多次输入错误，正在刷新二维码...\n"
            : "\n二维码已过期，正在刷新...\n",
        );
        qr = await fetchBotQrCode({
          baseUrl,
          botType,
          localTokenList: opts.localTokenList ?? localTokenList(dataDir),
          fetchImpl,
          routeTag,
          timeoutMs: 15_000,
        });
        if (!qr?.qrcode || !qr?.qrcode_img_content) throw new Error("刷新二维码失败");
        currentBase = baseUrl;
        scannedPrinted = false;
        writeLoginQr(dataDir, showQr(stdout, qr.qrcode_img_content));
        break;
      }
      case "binded_redirect":
        throw new Error("服务器返回 binded_redirect，但没有签发新的 bot token。请在微信里解除旧绑定后重试。");
      case "confirmed": {
        if (!status.ilink_bot_id) throw new Error("登录失败：服务器未返回 ilink_bot_id");
        if (!status.bot_token) throw new Error("登录失败：服务器未返回 bot_token");
        if (!status.ilink_user_id) throw new Error("登录失败：服务器未返回扫码用户 ilink_user_id");
        let savedBase;
        try {
          savedBase = validateConfirmedBaseUrl(status.baseurl, baseUrl);
        } catch (err) {
          if (err instanceof HostRejectedError) {
            throw new Error(`登录失败：baseurl 主机不被接受 (${err.host || "invalid"})`);
          }
          throw err;
        }
        const session = {
          bot_token: status.bot_token,
          ilink_user_id: status.ilink_user_id,
          ilink_bot_id: status.ilink_bot_id,
          baseurl: savedBase,
          saved_at: new Date().toISOString(),
        };
        saveSession(dataDir, session);
        stdout.write("\n已连接。机主已写入允许名单。\n");
        emit(log, "info", "login confirmed and owner allowlist saved");
        return {
          connected: true,
          ilinkUserId: session.ilink_user_id,
          ilinkBotId: session.ilink_bot_id,
          baseurl: savedBase,
        };
      }
      default:
        emit(log, "warn", "login status unrecognized");
        break;
    }

    if (pollIntervalMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }
  throw new Error("登录超时，请重试。");
}
