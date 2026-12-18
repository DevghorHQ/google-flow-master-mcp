# DevGhor Flow Master: Windows installer for Claude Code (user scope, all projects).
# Usage (normal PowerShell, inside the repository folder):
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -DataDir "D:\AI\flow-master-data"
#   ... -Browser "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe"   (Brave, Edge or another Chromium)
#   ... -AllAgents   (also Codex, OpenCode, VS Code, Antigravity / Gemini CLI: every installed agent, one shared data folder)
# Without the `claude` command (Claude desktop app only) it writes the entry into ~\.claude.json itself.
param(
  [string]$DataDir = "$env:LOCALAPPDATA\devghor-flow-master",
  [string]$Name = "flow-master",
  [string]$Browser = "",
  [switch]$AllAgents
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

function Need($cmd, $hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd was not found. $hint" }
}
Need node "Install Node.js 22 or newer from https://nodejs.org"
Need npm "Install Node.js 22 or newer from https://nodejs.org"

$major = [int]((node -p "process.versions.node.split('.')[0]"))
if ($major -lt 22) { throw "Node.js 22 or newer is required (found $major)." }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Warning "ffmpeg not found: everything works except flow_review_video."
}

$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
npm ci
npm run check

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
$entry = Join-Path $repo "dist\index.js"
if ($Browser -and -not (Test-Path $Browser)) { throw "Browser not found: $Browser" }
$envArgs = @("-e", "FLOW_MCP_DATA_DIR=$DataDir")
if ($Browser) { $envArgs += @("-e", "FLOW_MCP_BROWSER_EXECUTABLE=$Browser") }

if ($AllAgents) {
  $regArgs = @("scripts\register-agents.mjs", "--data-dir", $DataDir, "--name", $Name)
  if ($Browser) { $regArgs += @("--browser", $Browser) }
  node @regArgs
  if ($LASTEXITCODE -ne 0) { throw "Registering the agents failed." }
} elseif (Get-Command claude -ErrorAction SilentlyContinue) {
  claude mcp remove --scope user $Name 2>$null | Out-Null
  claude mcp add --scope user $Name @envArgs -- node "$entry"
} else {
  # Claude desktop app without the CLI: add the server to ~\.claude.json (user scope), keeping every other entry.
  $config = Join-Path $env:USERPROFILE ".claude.json"
  $script = @'
const fs = require("fs");
const [file, name, entry, dataDir, browser] = process.argv.slice(2);
const json = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) : {};
json.mcpServers = json.mcpServers || {};
const env = { FLOW_MCP_DATA_DIR: dataDir };
if (browser) env.FLOW_MCP_BROWSER_EXECUTABLE = browser;
json.mcpServers[name] = { type: "stdio", command: "node", args: [entry], env };
fs.writeFileSync(file, JSON.stringify(json, null, 2));
'@
  # Run from a file: Windows PowerShell 5.1 drops the quotes inside `node -e "<code>"`.
  $tmp = Join-Path $env:TEMP "flow-master-register.cjs"
  Set-Content -Path $tmp -Value $script -Encoding UTF8
  node $tmp $config $Name $entry $DataDir $Browser
  Remove-Item $tmp -Force
  Write-Host "Added '$Name' to $config. Restart the Claude app to load it."
}

$ext = Join-Path $repo "extension"
Set-Clipboard -Value $ext
Write-Host ""
if ($AllAgents) {
  Write-Host "Done. Every installed agent now has the '$Name' MCP server, sharing one data folder." -ForegroundColor Green
} else {
  Write-Host "Done. Claude Code now has the '$Name' MCP server in every project." -ForegroundColor Green
  Write-Host "Other agents too (Codex, OpenCode, VS Code, Antigravity): run again with -AllAgents"
}
Write-Host "Data folder: $DataDir  (policy.json and ledger.jsonl live here)"
Write-Host ""
Write-Host "Last step, once: in the browser where you are signed in to Google (Chrome: chrome://extensions, Brave: brave://extensions, Edge: edge://extensions)"
Write-Host "  > Developer mode > Load unpacked >"
Write-Host "  $ext   (path copied to clipboard)"
Write-Host "Then tell Claude: Connect my Google Flow account as personal"
