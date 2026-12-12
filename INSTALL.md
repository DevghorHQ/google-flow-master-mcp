# Install and use DevGhor Flow Master

A step-by-step lesson: about 15 minutes from nothing to your first video. Every step before section 6 is free.

## Requirements

- Node.js 22 or newer, and Git
- Google Chrome, Brave or Microsoft Edge where your Google account is signed in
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

It checks Node.js, runs `npm ci` and all tests, then registers `flow-master` for every project. With the `claude` command it uses `claude mcp add --scope user`; with only the Claude desktop app it writes the same entry into `~\.claude.json` (other servers are kept). Restart Claude afterwards.

Using Brave or Edge instead of Chrome? Tell the installer where it is:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -Browser "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe"
# Edge: -Browser "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
```

This sets `FLOW_MCP_BROWSER_EXECUTABLE`, the browser the server starts for Flow. On macOS or Linux add `-e FLOW_MCP_BROWSER_EXECUTABLE=/path/to/browser` to `claude mcp add`.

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

## 3. Load the DevGhor Flow Login Bridge (once)

In the browser where your Google account is already signed in:

1. Open `chrome://extensions/` (Brave: `brave://extensions/`, Edge: `edge://extensions/`) and turn on **Developer mode**.
2. Click **Load unpacked** and choose this repository's `extension` folder.
3. Pin **DevGhor Flow Login Bridge**.

No password, 2FA code, cookie export or browser restart is needed.

## 4. Connect your Google accounts

Tell your assistant: *"Connect my Google Flow account as personal."*

1. The assistant calls `flow_begin_account_connection` and stops.
2. Open the extension, click **Connect Flow**, wait for **Session sent**, and reply "connected".
3. A temporary Google account chooser opens. Pick the account, and **do not close that window yourself**; it closes on its own when the connection is done.
4. `flow_list_accounts` shows it as `connected`.

During the connection the server turns Flow's "Confirm before generating" setting to **Never** inside its own profile, so generation never waits for a click. Your safety comes from the prepare → confirm step instead.

Repeat with another name (`studio`, `backup`, …) for each extra account. Each gets its own isolated profile and its own daily limits.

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

It holds `policy.json` (your limits), `ledger.jsonl` (spend history), `profiles/` (signed-in browser profiles: keep private, never commit or sync), `jobs/` and `diagnostics/`.
