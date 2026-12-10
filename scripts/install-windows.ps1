# DevGhor Flow Master: Windows installer for Claude Code (user scope, all projects).
# Usage (normal PowerShell, inside the repository folder):
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -DataDir "D:\Development\All AI\MCP\flow-master-data"
param(
  [string]$DataDir = "$env:LOCALAPPDATA\devghor-flow-master",
  [string]$Name = "flow-master"
)
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

function Need($cmd, $hint) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { throw "$cmd was not found. $hint" }
}
Need node "Install Node.js 20 or newer from https://nodejs.org"
Need npm "Install Node.js 20 or newer from https://nodejs.org"
Need claude "Install Claude Code first: https://docs.claude.com/en/docs/claude-code"

$major = [int]((node -p "process.versions.node.split('.')[0]"))
if ($major -lt 20) { throw "Node.js 20 or newer is required (found $major)." }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Warning "ffmpeg not found: everything works except flow_review_video."
}

$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1"
npm ci
npm run check

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
$entry = Join-Path $repo "dist\index.js"
claude mcp remove --scope user $Name 2>$null | Out-Null
claude mcp add --scope user $Name -e "FLOW_MCP_DATA_DIR=$DataDir" -- node "$entry"

$ext = Join-Path $repo "extension"
Set-Clipboard -Value $ext
Write-Host ""
Write-Host "Done. Claude Code now has the '$Name' MCP server in every project." -ForegroundColor Green
Write-Host "Data folder: $DataDir  (policy.json and ledger.jsonl live here)"
Write-Host ""
Write-Host "Last step, once: Chrome > chrome://extensions > Developer mode > Load unpacked >"
Write-Host "  $ext   (path copied to clipboard)"
Write-Host "Then tell Claude: Connect my Google Flow account as personal"
