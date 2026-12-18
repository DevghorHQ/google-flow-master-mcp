# Install and use DevGhor Flow Master

A step-by-step lesson: about 15 minutes from nothing to your first video. Every step before section 6 is free.

## Requirements

- Node.js 22 or newer, and Git
- Any Chromium browser where your Google account is signed in: Chrome, Brave, Edge, Opera, Vivaldi or Chromium. It does **not** need to be your default browser.
- A Google account with Google Flow access
- FFmpeg on PATH (optional, only for `flow_review_video`)

Do not install Playwright's bundled Chromium, do not start your normal browser with remote debugging, and do not put the repository in a temporary or scratch folder.

## 1. Get the code

```bash
git clone https://github.com/DevGhorHQ/google-flow-master-mcp.git
cd google-flow-master-mcp
```

## 2. Install for your client

### Claude Code on Windows (one command)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
# keep data on another drive:
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -DataDir "D:\AI\flow-master-data"
```

To register it in **every installed agent** (Claude Code, Codex, OpenCode, VS Code agent mode, Antigravity and Gemini CLI) with one shared data folder, add `-AllAgents`. Only agents whose config folder exists are written, other MCP entries are kept, and each changed file is copied to `<file>.bak` first:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -DataDir "D:\AI\flow-master-data" -AllAgents
# registration only, after a build (also on macOS / Linux):
npm run register:agents -- --data-dir "D:\AI\flow-master-data" [--browser <exe>] [--only claude,codex,opencode,vscode,gemini] [--dry-run]
```

It checks Node.js, runs `npm ci` and all tests, then registers `flow-master` for every project. With the `claude` command it uses `claude mcp add --scope user`; with only the Claude desktop app it writes the same entry into `~\.claude.json` (other servers are kept). Restart Claude afterwards.

The server finds the browser the extension runs in (from the running program, else its usual install folder) and uses that same browser for Flow. Only if it cannot find it, tell the installer where it is:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -Browser "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe"
```

This sets `FLOW_MCP_BROWSER_EXECUTABLE`. On macOS or Linux add `-e FLOW_MCP_BROWSER_EXECUTABLE=/path/to/browser` to `claude mcp add`.

### Claude Code on macOS or Linux

```bash
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
npm run check
claude mcp add --scope user flow-master -- node "$(pwd)/dist/index.js"
```

### Claude Desktop

Run `npm ci` and `npm run check`, then add this to `claude_desktop_config.json` (Settings → Developer → Edit Config) and restart Claude:

```json
{
  "mcpServers": {
    "flow-master": {
      "command": "node",
      "args": ["C:\\absolute\\path\\to\\google-flow-master-mcp\\dist\\index.js"],
      "env": { "FLOW_MCP_DATA_DIR": "C:\\absolute\\path\\to\\flow-master-data" }
    }
  }
}
```

### Antigravity

```powershell
npm run setup:antigravity
```

Then in Antigravity: Settings → Customizations → Installed MCP Servers → Refresh, and check that `flow-master` is enabled.

### Codex and other stdio clients

See `examples/codex-config.toml` and `examples/mcp.json`. Always use the absolute path to `dist/index.js`.

## 3. Load the DevGhor Flow Login Bridge (once per browser)

In each browser (and profile) where a Google email you want for Flow is signed in:

1. Open its extensions page: `chrome://extensions`, `brave://extensions`, `edge://extensions`, `opera://extensions` or `vivaldi://extensions`, and turn on **Developer mode**.
2. Click **Load unpacked** and choose this repository's `extension` folder.
3. Pin **DevGhor Flow Login Bridge** (the Google Flow logo) to the toolbar.

The popup shows:

| Row | Meaning |
|---|---|
| Flow MCP (desktop) | Connected when the server is running on this computer |
| This browser | The browser the extension found itself in, e.g. Brave 131 |
| Flow account | Connected / Session sent / Not connected for the email you picked |
| Credits | Credits left, plan (e.g. PRO) and reset time, read from Flow |

Buttons: **Connect Google Flow** (send this browser's session), **Check connection** (re-read the account and credits in Flow), **Open Google Flow** (opens Flow for that email in this same browser, to see it yourself), **Reload extension**.

No password, 2-step code, cookie export, browser restart or default-browser change is needed.

## 4. Set up and connect your Google accounts

Tell your assistant: *"Set up Google Flow."* It calls `flow_setup_status` and walks you through this checklist, asking each question as a choice:

1. **Which browser(s), profile(s) and Google email(s)** you want to use.
2. **Connect each email.** The assistant calls `flow_begin_account_connection` and stops. In the popup, pick the email under *Google account to use for Flow*, click **Connect Google Flow**, wait for **Session sent**. You can do this in several browsers or profiles now. Then reply "connected".
3. The assistant calls `flow_complete_account_connection`. Each email is selected and checked **invisibly**, and its email, plan and credits are shown. Google's account chooser opens only if that fails; then click your account and leave the window open, it closes by itself.
4. **Browser profile.** It is found from the extension. If several profiles could match, you are asked for the profile name as your browser shows it.
5. **Where to keep the record**, usually the folder where your generated files go. `flow-connections.json` is written there: emails, browsers, profiles, credits and defaults. It never contains cookies or passwords; the signed-in sessions stay in the server's private data folder.
6. **How to pick the account for each job**: ask every time, or use the one with the most credits (`flow_account_overview` reads them live).
7. **Image defaults**: model, aspect ratio, number of outputs, thinking level (Low / Medium / High).
8. **Video defaults**: model, aspect ratio, number of outputs (and length).

For 7 and 8 the assistant offers only what `flow_inspect_account` reports for your account, with Flow's own credit cost for each setting. You can change any of it later: *"Change my video default to 9:16, 8 seconds."*

The connection stays saved, so you do not reconnect every day; only if Google signs that account out. During the connection the server turns Flow's "Confirm before generating" setting to **Never** inside its own profile, so generation never waits for a click. Your safety comes from the prepare → confirm step instead.

A free Google account has about 50 Flow credits; paid plans 250 to 1,000 or more a month. Each connected email has its own isolated profile and its own daily limits. Using several free accounts only to collect more free credits may break Google's rules and get accounts suspended.

## 5. Check it works (free)

Ask: *"What can Flow Master do?"* and then *"Inspect my Flow account."* The answer lists the models, aspect ratios, video lengths (for example 3–15 seconds on Omni Flash) and output counts your account offers.

## 6. Your first image and video

Ask in any language, for example:

> "Make a 4:5 Facebook ad image with Nano Banana for my bakery, headline 'Fresh Every Morning'. Save it in D:\Ads."

> "Make a 10-second 9:16 video of fresh bread coming out of the oven, slow push-in, warm light. Save it in D:\Ads."

What happens each time:

1. The assistant calls `flow_prepare_image` / `flow_prepare_video` and shows a summary: model, ratio, length, prompt, what is left of today's limit. **Nothing is spent yet.**
2. You reply "yes". Only then `flow_confirm` runs it in Flow.
3. `flow_job_status` waits for Flow and downloads the original file into your folder (an image takes about 30 seconds, a video about a minute), with a `.flow.json` manifest next to it.
4. For a video, `flow_review_video` shows 8 frames so you can check it before you use it.

Good habits:

- Start with a free image (Nano Banana 3 costs 0 credits) before a paid video.
- Put any words that must appear in the picture in quotes in your prompt, and check the spelling in the result. AI sometimes adds made-up numbers to charts or screens; check them before you publish an ad.
- Say which folder the file should go to (a full path such as `D:\Ads`); the assistant needs it for every request.
- Name a Flow project (`flowProject`) if you want results grouped; otherwise the current project is used.

## 7. If something goes wrong

| Message or problem | What to do |
|---|---|
| `processing` or `downloading` for a long time | Ask for the status of the **same job ID** again, or ask to download that job. Never generate it again: that would pay twice. |
| `login_required` / signed out | Run the connection again (section 4). |
| Popup says *Flow MCP: Not running* | Start your AI app (the server runs inside it), then reopen the popup. |
| Popup cannot list your Google accounts | Your browser blocked Google's account list. Connect anyway: Google's chooser window opens and you pick the account there. |
| Asked for a profile name | Type the profile name exactly as your browser shows it in its profile menu. |
| `unsupported_option` | The model, ratio or length is not offered on your account. Ask to inspect the account and choose from what it lists. Nothing was spent. |
| `budget_exceeded` | Today's limit in `policy.json` is reached. Raise it there by hand, or wait until tomorrow. |
| `ui_changed` | Google changed the Flow page. Update the code (`git pull`, `npm ci`, `npm run check`) and restart Claude. If it still fails, open an issue with the message. |
| The login window was closed by hand | Start the connection again and leave the window open. |


## Where your data lives

Default data folder (change it with `FLOW_MCP_DATA_DIR`):

| OS | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\devghor-flow-master` |
| macOS | `~/Library/Application Support/devghor-flow-master` |
| Linux | `~/.local/share/devghor-flow-master` |

It holds `policy.json` (your limits), `preferences.json` (your defaults and choices), `accounts.json`, `ledger.jsonl` (spend history), `profiles/` (signed-in browser profiles: keep private, never commit or sync), `jobs/` and `diagnostics/`.
