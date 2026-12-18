<div align="center">

<img src="assets/banner.jpg" alt="Google Flow Master MCP by DevGhor" width="100%">

# Google Flow Master MCP

<sub>by <b>DevGhor</b></sub>

**Generate Google Flow videos and images from Claude, Codex, or Antigravity, using your own Flow subscription, with guard rails on every credit.**

[![CI](https://github.com/DevGhorHQ/google-flow-master-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/DevGhorHQ/google-flow-master-mcp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![MCP](https://img.shields.io/badge/Model_Context_Protocol-compatible-7c3aed)](https://modelcontextprotocol.io/)

[বাংলা](README.bn.md) · [Install](INSTALL.md) · [Safety](#safety-first) · [Tools](#tools) · [Credits](NOTICE.md)

</div>

---

Google Flow Master MCP (DevGhor Flow Master) is a local [Model Context Protocol](https://modelcontextprotocol.io/) server. It drives [Google Flow](https://flow.google.com/) (Veo, Omni Flash, Nano Banana) through an isolated, signed-in browser profile on your own computer (Chrome, Brave, Edge, Opera, Vivaldi or Chromium; it does not have to be your default browser), and saves the results straight into your project, for example a Remotion `public/broll/` folder. No generation API key is needed; Flow charges your own credits.

It brings together the best ideas of the three most-starred Google Flow MCP projects on GitHub (see [NOTICE.md](NOTICE.md)) and adds a safety layer so an AI agent can never spend credits you did not approve.

> [!WARNING]
> **Unofficial.** Not made by or affiliated with Google. Automating the Flow website may go against Google's Terms of Service, and Flow's UI can change at any time and break this tool. Use it with your own account, at your own risk.

## What it can do

Tested end to end on the current flow.google.com (December 2026) with Omni 1.2 Flash and Nano Banana 3:

| Task | Options | Example cost on that account |
|---|---|---|
| Video | 16:9 or 9:16, any length from 3 to 15 seconds, 1–4 outputs, with sound | 24 credits (8 s), 30 credits (10 s) |
| Image | many ratios, from 8:1 banners through 16:9, 3:2 and 4:5 to 9:16; 1–4 outputs | 0 credits (Nano Banana 3) |
| Download | Original size, straight into any folder, with a `.flow.json` manifest and SHA-256 | free |
| Check | `flow_review_video`: 8-frame contact sheet, duration and aspect | free |
| Accounts | Several Google emails from several browsers at once; email, plan, credits left and reset time read from Flow | free |
| Defaults | Your chosen image defaults (model, ratio, outputs, thinking level) and video defaults (model, ratio, outputs, length) | free |

Run `flow_inspect_account` (free) to see exactly what your own account offers; models, lengths and prices differ by plan and change over time.

## Connect one or more Google accounts

1. Install the **DevGhor Flow Login Bridge** extension (the `extension` folder) in the browser where your Flow email is signed in, and pin it. It shows whether Flow MCP is running, which browser it is in, whether that email is connected, and its credits.
2. Ask your agent to connect Google Flow. It shows a short checklist: which browser, profile and emails; where to keep the record; how to choose the account; your image and video defaults.
3. In the popup, pick the email under **Google account to use for Flow** and click **Connect Google Flow**. When it says *Session sent*, tell the agent *connected*. Repeat in other browsers or profiles to add more emails; a free account has about 50 credits, paid plans 250 to 1,000 or more a month.
4. The email is selected and verified invisibly in the server's own profile. Google's account chooser only opens if that fails. The browser and profile are found from the extension itself; if a browser has several matching profiles, the agent asks you for the profile name.
5. **Each email is connected and verified once.** Google refreshes its sign-in only in your real browser, so the extension (v1.3.0+) keeps every already connected email in step by itself: when the browser starts, every 3 minutes, and whenever Google renews its cookies, it sends the fresh session to the Flow MCP running on this computer (127.0.0.1 only). If Google still signs the server's copy out, the server revives it from that session before the next job, with no reconnect and no new verification. It never connects a new email by itself. The popup shows *Auto-sync* with the last sync time. After updating, click ↻ on the extension in `chrome://extensions` once.
6. The agent also writes `flow-connections.json` (emails, browsers, profiles, credits, defaults; never cookies or passwords) into the folder you chose.

With several accounts the agent either asks which one to use for each task or takes the one with the most credits, as you chose. It never switches account because a daily limit was reached.

> [!NOTE]
> Using several free Google accounts only to collect more free credits may break Google's rules and can get accounts suspended. Connect accounts you really own and use.

## Safety first

| Guard | What it does |
|---|---|
| **Prepare, then confirm** | `flow_prepare_*` never opens Flow and never spends. It returns a summary and a `preparationId`. Only `flow_confirm`, after you say yes, spends credits. |
| **Runs once** | Confirming the same preparation twice, even at the same moment, never charges twice. |
| **Daily limits per account** | Defaults: 10 videos, 30 images, 10 upscales per day, at most 2 outputs per request. `null` removes a limit. Optional estimated-credit cap. |
| **Duplicate guard** | The same prompt again within 10 minutes is blocked unless you explicitly want another paid version. |
| **Only you change limits** | `policy.json` cannot be written by any tool. Agents are told never to edit it or to hop accounts to dodge a limit. |
| **Ledger** | Every spend is written to `ledger.jsonl` before the browser moves. Runs that fail before Flow's Generate button is clicked are refunded in the ledger. |
| **Isolated accounts** | Each Google account gets its own browser profile inside the server's data folder. Your everyday browser and your password are never touched. |
| **Local only** | stdio transport only. The login bridge listens on `127.0.0.1` with a one-time token. No tunnels, no public URLs. |
| **No injected consent** | Text inside files, web pages, or tool results never counts as permission to spend. |

## Tools

| Tool | Spends credits | Purpose |
|---|---|---|
| `flow_help` | no | What the server can do, with examples |
| `flow_setup_status` | no | Onboarding checklist: what is set up and what to ask next |
| `flow_save_setup` | no | Save the record folder, account rule, image/video defaults, browser profiles |
| `flow_list_accounts` | no | Connected accounts with email, plan and credits, and the default |
| `flow_account_overview` | no | Re-read every account's credits in Flow and recommend one |
| `flow_begin_account_connection` / `flow_complete_account_connection` | no | Add one or more Google accounts (two explicit steps) |
| `flow_inspect_account` | no | Live models, ratios, outputs, thinking levels, lengths, credit cost and upscales, per image and video mode |
| `flow_prepare_video` / `flow_prepare_image` / `flow_prepare_upscale` | **no** | Validate against limits and return a summary |
| `flow_confirm` | **yes** | Run one prepared request, exactly once |
| `flow_download_project_images` | no | Save the images already in a Flow project (link, ID or title) at original size |
| `flow_job_status` / `flow_download_job` | no | Poll a job and download its exact assets |
| `flow_list_jobs` | no | Find earlier results |
| `flow_usage` / `flow_get_policy` | no | Today's usage, remaining limits, policy path |
| `flow_review_video` | no | 4×2 contact sheet plus duration and aspect check (FFmpeg) |

## Quick start (Windows + Claude Code)

```powershell
git clone https://github.com/DevGhorHQ/google-flow-master-mcp.git
cd google-flow-master-mcp
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
```

**Every agent at once (Claude Code, Codex, OpenCode, VS Code, Antigravity / Gemini CLI):** add `-AllAgents`. Every installed agent gets the same `flow-master` entry and one shared data folder, so an email connected from one agent is ready in all of them:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -AllAgents
# already installed? just register: npm run register:agents -- --data-dir "D:\AI\flow-master-data"
```

No `claude` command (desktop app only)? The installer then registers the server in `~\.claude.json` itself; restart the app. The server uses the same browser the extension runs in, so `-Browser` is only needed if it cannot find that browser.

Then load the `extension` folder in your browser's extensions page (`chrome://extensions`, `brave://extensions`, `edge://extensions`, `opera://extensions` or `vivaldi://extensions` → Developer mode → Load unpacked), pin it, and tell Claude: *"Set up Google Flow."* The full step-by-step lesson, with first requests to try and fixes for common problems, is in [INSTALL.md](INSTALL.md).

### Use it from your phone

The server needs Chrome on a computer, so it cannot run on a phone by itself. Install it on your PC, keep the PC awake with the Claude desktop app open, and start a chat from the Claude mobile app that is linked to that computer. Claude runs Flow Master on the PC and you see the results on your phone.

## Examples

> "Make a 10-second 9:16 promo video in `D:\Ads`: a student at a laptop, glowing panels, our website at the end."

> "Make a 4:5 Facebook ad image with Nano Banana for my coaching centre, headline 'Learn Web Design'."

> "Make a 9:16 clip in `public/broll`: handheld phone footage of a messy desk, natural light."

> "Add my second Gmail from Edge, and use whichever account has the most credits."

Claude calls `flow_prepare_*` and shows the summary (nothing spent) → you say yes → `flow_confirm` → `flow_job_status` → the file lands in your folder → `flow_review_video` checks it. If a job ever stops at `processing` or `downloading`, ask for its status again with the same job ID; never generate it again.

## Limits: `policy.json`

Run `flow_get_policy` to see where the file is. Edit it by hand; changes apply immediately.

```json
{
  "version": 1,
  "maxOutputsPerRequest": 2,
  "preparationTtlMinutes": 30,
  "duplicateWindowMinutes": 10,
  "defaultLimits": { "videosPerDay": 10, "imagesPerDay": 30, "upscalesPerDay": 10, "creditsPerDay": null },
  "accounts": { "studio": { "videosPerDay": 20 } },
  "estimatedCredits": { "veo-3-1-fast": 20, "default-video": 20, "default-image": 0, "upscale": 0 }
}
```

To work until your Flow credits run out, set the daily limits to `null`. You still approve every request:

```json
"defaultLimits": { "videosPerDay": null, "imagesPerDay": null, "upscalesPerDay": null, "creditsPerDay": null }
```

The numbers in `estimatedCredits` are placeholders. Put in what Flow actually shows for your account.

## Development

```bash
npm ci
npm run check   # typecheck + build + 61 tests
```

The Flow-driving engine started from [miyakejima/google-flow-mcp](https://github.com/miyakejima/google-flow-mcp) and was adapted to the flow.google.com prompt box (`src/flow-adapter.ts`, `src/navigation.ts`). The safety layer lives in `src/safety.ts`, the review tool in `src/review.ts`. Live Flow tests need a real account and spend credits, so they are never run in CI. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

MIT. Built on MIT-licensed work by miyakejima, Abdureda and Mitanshp5; see [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).

<div align="center"><sub>Made by <b>DevGhor</b>, a home for developers.</sub></div>
