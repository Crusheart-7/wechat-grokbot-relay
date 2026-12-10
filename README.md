# WeChat ↔ Grok Bot Relay

A small, dependency-free **Node.js relay that lets one person's personal WeChat chat with a Grok Bot assistant**.

The relay long-polls Tencent's iLink Bot API for new WeChat messages, forwards allowed text to a **webhook-triggered Grok Bot routine**, and sends the assistant's answer back to WeChat through a local reply endpoint. It does **not** need OpenClaw, and it does **not** need a public inbound port.

[中文操作手册 (Chinese operator guide)](README.zh-CN.md) · [Grok Bot skill](skill/SKILL.md) · [iLink protocol notes](skill/source/docs/ilink-protocol_zh_CN.md) · [License](LICENSE)

## What it does

- **QR login** with the owner's own WeChat. The person who scans becomes the only entry in the allowlist.
- **Long-polls** `getupdates` on the iLink Bot API and keeps a cursor, so a restart neither misses nor re-forwards messages.
- **Filters** by allowlist: messages from anyone else are dropped and never overwrite the owner's `context_token`.
- **Deduplicates** by message id (uint64 ids are kept exact, even though they do not fit in a JS number).
- **Forwards** each allowed text as a job (`job_id`, `from`, `text`, `received_at`) to the Grok Bot webhook routine, with retry and backoff on network errors, 408, 429 and 5xx.
- **Replies** through `node reply.mjs <job_id> <file>` (or `POST 127.0.0.1:8787/eric/replies`). Each reply goes back to the user who sent that job, with the `context_token` captured for that message, and is sent at most once.
- **Renders the login QR code locally** (no download of QR images).
- **Redacts** tokens and `Authorization` headers in logs.

## Architecture

```mermaid
flowchart LR
    WX["Owner's WeChat app"]
    ILINK["Tencent iLink Bot API<br/>ilinkai.weixin.qq.com"]

    subgraph BOX["Same machine as the Grok Bot"]
        subgraph RELAY["wechat-relay (Node.js 24, no npm runtime deps)"]
            POLL["Long-poll getupdates<br/>cursor + dedupe"]
            ALLOW["Allowlist filter<br/>(owner only)"]
            JOBS["Job store<br/>data/jobs/"]
            REPLY["Reply endpoint<br/>127.0.0.1:8787/eric/replies"]
        end
        BOT["Grok Bot webhook routine<br/>「微信消息回复」"]
    end

    WX <--> ILINK
    ILINK -- "new messages" --> POLL
    POLL --> ALLOW --> JOBS
    JOBS -- "POST job_id, from, text<br/>Authorization: Bearer sender key" --> BOT
    BOT -- "node reply.mjs job_id file" --> REPLY
    REPLY -- "sendmessage (context_token of that job)" --> ILINK
```

Messages in one conversation are handed to the assistant in order: the next one waits until the previous webhook call finishes.

## Repository layout

| Path | Contents |
| --- | --- |
| `src/ilink/` | iLink API client, host validation, QR login, log redaction (partly adapted from Tencent's plugin, see [NOTICE](NOTICE)) |
| `src/relay/` | Job store, webhook delivery, local reply server |
| `src/qr/` | Offline QR code generator |
| `bin/run.sh` | `start` / `stop` / `status` with nohup, pidfile and log rotation |
| `login.mjs`, `reply.mjs` | QR login entry point; submit a reply without putting the token on the command line |
| `test/`, `support/` | Test suite and helpers (local mock iLink and webhook servers only) |
| `README.zh-CN.md` | Detailed operator guide in Chinese |
| `skill/` | The same relay packaged as a reusable **Grok Bot skill** 「微信渠道接入」: step-by-step install, routine prompt template, examples, protocol doc, upstream attribution |

## Requirements

- Node.js 24 or newer (ESM). No npm runtime dependencies.
- The relay and the Grok Bot must run on the **same machine**, because the reply endpoint only listens on `127.0.0.1`.
- A Grok Bot routine with a **webhook** trigger, and the owner's own WeChat to scan the login QR code.

## Quick start

```bash
git clone https://github.com/Crusheart-7/wechat-grokbot-relay.git
cd wechat-grokbot-relay
npm test                                   # self-test, offline
```

1. **Create the webhook routine** in the Grok Bot app (name suggestion: 「微信消息回复」). Use the prompt in [`skill/source/routine-prompt.example.md`](skill/source/routine-prompt.example.md). Copy the routine's webhook URL and sender key from its panel into `data/secrets/eric_webhook.json` (mode `600`), following [`skill/source/examples/eric_webhook.example.json`](skill/source/examples/eric_webhook.example.json):

   ```json
   {
     "url": "https://api2.cursor.sh/automations/webhook/<YOUR_WEBHOOK_ID>",
     "key": "<YOUR_WEBHOOK_SENDER_KEY>"
   }
   ```

2. **Log in** with the owner's WeChat:

   ```bash
   export ILINK_BASE_URL=https://ilinkai.weixin.qq.com
   node login.mjs
   ```

3. **Start** the relay:

   ```bash
   bash bin/run.sh start
   bash bin/run.sh status
   curl -s http://127.0.0.1:8787/healthz     # {"ok":true,...}
   ```

4. **Reply** to a job from the routine:

   ```bash
   node reply.mjs <job_id> /tmp/wx-reply-<job_id>.txt
   ```

Full details (environment variables, reply status codes, shared vs. independent conversation mode) are in the [Chinese operator guide](README.zh-CN.md) and the [skill](skill/SKILL.md).

By default the relay connects to no host at all. It only talks to the WeChat backend when `ILINK_BASE_URL` is set, or when a base URL was saved at login.

## Self-test

```bash
npm test        # same as: node --test
```

The suite starts local mock iLink and webhook servers and never contacts `ilinkai.weixin.qq.com` or the WeChat CDN. It covers:

- uint64 message id handling and log redaction
- iLink host validation (rejects lookalike hosts and the CDN)
- QR login, verification codes and redirect checks
- refusing to start with an empty allowlist
- forwarding an allowlisted message once and rejecting strangers
- reply isolation per job, serial processing, duplicate message ids
- webhook retry without double delivery
- resuming the cursor after a restart
- concurrent duplicate replies sent only once
- ambiguous sends not resent
- unknown, expired and bad-token replies
- `reply.mjs` not exposing the token on the command line

Result on 2026-12-10: **24 tests, 24 passed, 0 failed**.

## Security notes

- Everything under `data/` is runtime state: the bot session, allowlist, cursor, jobs, logs, and the secrets in `data/secrets/` (webhook URL and sender key, `reply_token`, context tokens). It is listed in `.gitignore` and is **not** part of this repository. Each installation creates its own by logging in.
- Files under `data/` are created with mode `0600`, directories with `0700`.
- The reply endpoint listens on `127.0.0.1` only and requires the reply token.
- Only the WeChat account that scanned the QR code is allowed to talk to the bot.
- Never paste webhook URLs, sender keys, bot tokens or QR codes into chat, issues or commits.

## Built with Grok Build

The relay was written on **2026-11-07** by a **Grok Build** cloud agent (then called Cursor). The agent produced the Node.js relay, the iLink client adapted from Tencent's open-source plugin, the offline QR generator, the local reply endpoint, the run script and the test suite. Later work (the Grok Bot skill packaging, cleanup for open-sourcing and this README) was done in December 2026 with a Grok Bot assistant.

### Timeline

| Date | What happened |
| --- | --- |
| 2026-11-07 | Prototype of the relay built with a Grok Build cloud agent. |
| 2026-12-10 | During **MLH Global Hack Week: Open Source Week** (Dec 4–10, 2026), the relay was packaged as a reusable Grok Bot skill 「微信渠道接入」, cleaned of all runtime state and secrets, documented in English and open-sourced here. |

File and commit dates were not altered.

## License

MIT. Copyright (C) 2026 Tencent; Copyright (C) 2026 Eric WeChat relay authors.

Portions of `src/ilink/api.mjs`, `src/ilink/login.mjs` and `src/ilink/redact.mjs` are adapted from the MIT-licensed package `@tencent-weixin/openclaw-weixin` 2.4.10 (Copyright (C) 2026 Tencent). See [LICENSE](LICENSE), [NOTICE](NOTICE) and [`skill/source/vendor/`](skill/source/vendor/).

---

## 中文简介

这是一个不依赖 OpenClaw 的 Node.js 中继：让**机主自己的个人微信**和一个 Grok Bot 助手互发文本。中继按腾讯 iLink Bot 协议长轮询收消息，只放行允许名单里的机主本人，把文本 POST 给一条 webhook 触发的 Grok Bot 例行任务；助手用 `node reply.mjs <job_id> <文件>` 把回复交回中继，中继再发回微信。

- 原型在 **2026-11-07** 由 Grok Build（当时叫 Cursor）云端智能体写成。
- **2026-12-10**，在 MLH Global Hack Week: Open Source Week 期间，整理成可复用的 Grok Bot 技能、清掉运行状态和密钥后开源。文件和提交日期没有改动。
- 详细操作见 [README.zh-CN.md](README.zh-CN.md)，技能说明见 [skill/SKILL.md](skill/SKILL.md)。
- 自测：`npm test`，2026-12-10 结果 24/24 通过。
