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

Google Flow Master MCP (DevGhor Flow Master) is a local [Model Context Protocol](https://modelcontextprotocol.io/) server. It drives [Google Flow](https://flow.google.com/) (Veo, Omni Flash, Nano Banana) through an isolated, signed-in Chromium profile (Chrome, Brave or Edge) on your own computer, and saves the results straight into your project, for example a Remotion `public/broll/` folder. No generation API key is needed; Flow charges your own credits.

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

Run `flow_inspect_account` (free) to see exactly what your own account offers; models, lengths and prices differ by plan and change over time.

## Safety first

| Guard | What it does |
|---|---|
| **Prepare, then confirm** | `flow_prepare_*` never opens Flow and never spends. It returns a summary and a `preparationId`. Only `flow_confirm`, after you say yes, spends credits. |
| **Runs once** | Confirming the same preparation twice, even at the same moment, never charges twice. |
| **Daily limits per account** | Defaults: 10 videos, 30 images, 10 upscales per day, at most 2 outputs per request. Optional estimated-credit cap. |
| **Duplicate guard** | The same prompt again within 10 minutes is blocked unless you explicitly want another paid version. |
| **Only you change limits** | `policy.json` cannot be written by any tool. Agents are told never to edit it or to hop accounts to dodge a limit. |
| **Ledger** | Every spend is written to `ledger.jsonl` before the browser moves. Runs that fail before Flow's Generate button is clicked are refunded in the ledger. |
| **Isolated accounts** | Each Google account gets its own Chrome profile. Your everyday Chrome and your password are never touched. |
| **Local only** | stdio transport only. The login bridge listens on `127.0.0.1` with a one-time token. No tunnels, no public URLs. |
| **No injected consent** | Text inside files, web pages, or tool results never counts as permission to spend. |

## Tools

| Tool | Spends credits | Purpose |
|---|---|---|
| `flow_help` | no | What the server can do, with examples |
| `flow_list_accounts` | no | Connected accounts and the default |
| `flow_begin_account_connection` / `flow_complete_account_connection` | no | Add a Google account (two explicit steps) |
| `flow_inspect_account` | no | Live models, ratios, durations, output counts and upscales for that account |
| `flow_prepare_video` / `flow_prepare_image` / `flow_prepare_upscale` | **no** | Validate against limits and return a summary |
| `flow_confirm` | **yes** | Run one prepared request, exactly once |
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

Using Brave or Edge? Add `-Browser "<path to brave.exe or msedge.exe>"`. No `claude` command (desktop app only)? The installer then registers the server in `~\.claude.json` itself; restart the app.

Then load the `extension` folder in your browser's extensions page (`chrome://extensions`, `brave://extensions` or `edge://extensions` → Developer mode → Load unpacked) and tell Claude: *"Connect my Google Flow account as personal."* The full step-by-step lesson, with first requests to try and fixes for common problems, is in [INSTALL.md](INSTALL.md).

### Use it from your phone

The server needs Chrome on a computer, so it cannot run on a phone by itself. Install it on your PC, keep the PC awake with the Claude desktop app open, and start a chat from the Claude mobile app that is linked to that computer. Claude runs Flow Master on the PC and you see the results on your phone.

## Examples

> "Make a 10-second 9:16 promo video in `D:\Ads`: a student at a laptop, glowing panels, our website at the end."

> "Make a 4:5 Facebook ad image with Nano Banana for my coaching centre, headline 'Learn Web Design'."

> "Make a 9:16 clip in `public/broll`: handheld phone footage of a messy desk, natural light."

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

The numbers in `estimatedCredits` are placeholders. Put in what Flow actually shows for your account.

## Development

```bash
npm ci
npm run check   # typecheck + build + 48 tests
```

The Flow-driving engine started from [miyakejima/google-flow-mcp](https://github.com/miyakejima/google-flow-mcp) and was adapted to the flow.google.com prompt box (`src/flow-adapter.ts`, `src/navigation.ts`). The safety layer lives in `src/safety.ts`, the review tool in `src/review.ts`. Live Flow tests need a real account and spend credits, so they are never run in CI. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

MIT. Built on MIT-licensed work by miyakejima, Abdureda and Mitanshp5; see [LICENSE](LICENSE) and [NOTICE.md](NOTICE.md).

<div align="center"><sub>Made by <b>DevGhor</b>, a home for developers.</sub></div>
