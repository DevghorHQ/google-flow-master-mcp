# Install DevGhor Flow Master

## Requirements

- Node.js 22 or newer, and Git
- Google Chrome (or another desktop Chromium) where your Google accounts are signed in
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

It checks Node.js, runs `npm ci` and all tests, then registers `flow-master` for every project with `claude mcp add --scope user`.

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

In the Chrome where your Google accounts are already signed in:

1. Open `chrome://extensions/` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this repository's `extension` folder.
3. Pin **DevGhor Flow Login Bridge**.

No password, 2FA code, cookie export or browser restart is needed.

## 4. Connect your Google accounts

Tell your assistant: *"Connect my Google Flow account as personal."*

1. The assistant calls `flow_begin_account_connection` and stops.
2. Open the extension, click **Connect Flow**, wait for **Session sent**, and reply "connected".
3. A temporary Google account chooser opens. Pick the account.
4. `flow_list_accounts` shows it as `connected`.

Repeat with another name (`studio`, `backup`, …) for each extra account. Each gets its own isolated profile and its own daily limits.

## 5. Check it works

Ask: *"What can Flow Master do?"* and then *"Inspect my Flow account."* Both are free. For the first paid test, prepare one small image.

## Where your data lives

Default data folder (change it with `FLOW_MCP_DATA_DIR`):

| OS | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\devghor-flow-master` |
| macOS | `~/Library/Application Support/devghor-flow-master` |
| Linux | `~/.local/share/devghor-flow-master` |

It holds `policy.json` (your limits), `ledger.jsonl` (spend history), `profiles/` (signed-in browser profiles: keep private, never commit or sync), `jobs/` and `diagnostics/`.
