# Changelog

All notable changes to DevGhor Flow Master are documented here. Versions 0.x are the upstream history of miyakejima/google-flow-mcp, on which this project is based.

## [1.4.1] - 2026-12-19

### Added

- `scripts/register-agents.mjs` (`npm run register:agents`): registers Flow Master in every installed agent at once (Claude Code, Codex, OpenCode, VS Code agent mode, Antigravity, Gemini CLI) with one shared data folder, so an email connected from one agent is ready in all of them. Other MCP entries are kept, each changed file is backed up to `<file>.bak`, an existing Codex `[mcp_servers.flow-master]` table is replaced instead of duplicated, and `--only`, `--browser` and `--dry-run` are supported
- `install-windows.ps1 -AllAgents` runs it after the checks

### Changed

- README, README.bn and INSTALL describe the one-time connection with automatic sync and the all-agent install

## [1.4.0] - 2026-12-19

### Added

- **Connect each email once, stay connected.** The DevGhor Flow Login Bridge (extension v1.3.0) now has a background worker. When the browser starts, every 3 minutes, and whenever Google refreshes its sign-in cookies, it sends that browser's fresh Google session to every Flow MCP running on this computer (127.0.0.1 only), but only for emails that were already connected once. It never connects a new email by itself
- Bridge endpoint `POST /sync`: takes such a fresh session for an already connected email, saves it privately next to the account's profile (`browser-sessions/<id>.sync.json`) and hands it at once to that account's open browser. A session for an unknown email is ignored
- Automatic revive: when Google signs an account's copied session out, Flow Master brings it back from the newest synced session, without a reconnect or a new verification. This happens at server start, when a sync arrives, and before any image, video, upscale or project download; the right email is picked again with Google's account chooser
- `flow_begin_account_connection` takes `email`: an email that is already connected (or can be revived) returns `ALREADY_CONNECTED` instead of a new connection
- Accounts report `lastSessionSyncAt`
- Popup: an "Auto-sync" row with the last sync time; a connected email shows "Connected · stays connected automatically" instead of a reconnect button, and an email that needs fixing sends a fresh session with no new verification

### Fixed

- A relaunched Flow profile could be given older saved cookies on top of newer ones it already had, which signed it out. Saved cookies are now used only when the profile lost its own sign-in, and a synced session only when it is newer
- Connecting a second email returned `ALREADY_CONNECTED` for the default account, so the new email could not be connected
- Connection failed with `net::ERR_ABORTED` when Google was still redirecting after the account chooser; that navigation is now retried
- The managed browser now exits cleanly (CDP `Browser.close`) so new cookies are written to its profile, and starts on a blank page so a session can be restored before the first Flow request
- Flow's newer home prompt box (no Agent settings) no longer stops the auto-approve check
- Saved session files are written with owner-only permissions

## [1.3.1] - 2026-12-17

### Added

- `null` for `videosPerDay`, `imagesPerDay` or `upscalesPerDay` in `policy.json` removes that daily limit, so work can go on until the account's Flow credits run out. The defaults stay 10 / 30 / 10, and every request still needs a yes
- The chat connects to a small supervisor (`src/index.ts`) that runs the real server (`src/server.ts`) behind it. A new build is picked up with the next request, and a crashed server starts again, without reconnecting or a new login. A running job is never cut off, and an interrupted request is never sent again

### Fixed

- Clip lengths other than 4, 6, 8 and 10 seconds could not be read, so setting one (for example 9) stopped the job and every later one

## [1.3.0] - 2026-12-17

### Added

- `flow_download_project_images`: saves the images already in a Flow project (by link, project ID or exact title) at original size, with the earlier versions behind a tile. No new login, no credits
- `flowProject` also accepts a project link or ID

### Fixed

- Reference files failed with "Flow's file input could not be found": Flow now uploads through the prompt box's "+" dialog. Each file is uploaded once per project, then picked in order, and the job stops before Generate unless every reference is attached
- `flowProject` was ignored when another project was already open. The named project is now always opened, and the job stops if it is not found
- Ingredients left in the prompt box by earlier work are cleared before a new job

## [1.2.1] - 2026-12-13

### Fixed

- A generation that Flow refused (its "Failed" tile, e.g. "We noticed some unusual activity … You have not been charged") stayed at `processing` forever. The tile is now caught while waiting, the job is marked `failed` with Flow's message, and a not-charged failure no longer counts against today's limit
- With no `flowProject`, the code opened the last project in Flow's list, which is the oldest one

### Changed

- One Flow project per account per day: the day's first job creates it and every later job that day goes into the same project

## [1.2.0] - 2026-12-13

Any browser, several Google accounts, and a guided setup.

### Added

- Any Chromium browser: Chrome, Brave, Edge, Opera, Vivaldi or Chromium, and it does not have to be the system default. The extension reports which browser it runs in; the server finds that browser's program, lists its profiles from `Local State`, and identifies the profile that has the extension (by extension ID, then by email). When several profiles still match, the agent asks the user for the profile name
- Several accounts at once: each browser or email sends its own session in one connection window, and `flow_complete_account_connection` connects all of them (or one, with `email`)
- Account details read from Flow's account panel: email, name, plan (e.g. PRO), credits left and the reset time
- `flow_setup_status`: onboarding checklist (browsers, profiles and emails; record folder; account choice; image and video defaults) with the next question to ask
- `flow_save_setup`: saves the user's record folder, account-choice rule (`ask` or `most_credits`), image defaults (model, ratio, outputs, thinking level), video defaults (model, ratio, outputs, length) and account profiles
- `flow_account_overview`: re-reads every connected account's credits in Flow and recommends one by the user's rule
- `flow-connections.json` in the folder the user chooses: accounts, browsers, profiles, credits and defaults. It never contains cookies or passwords; sessions stay in the private data folder
- `flow_inspect_account` now returns `promptBoxOptions` per mode: models, aspect ratios, output counts, thinking levels (images), lengths (videos) and Flow's own credit-cost label
- `thinkingLevel` (low / medium / high) for `flow_prepare_image`; prepare tools fill missing settings from the saved defaults
- New extension popup: Flow icon, connection status (desktop MCP, this browser, Flow account, credits), Google account picker, Check connection, Open Google Flow in the same browser, Reload extension, the connected accounts list, and the developer card

### Changed

- Connecting selects and verifies the chosen email invisibly through Google's account chooser in the server's own profile; the visible chooser window opens only as a fallback
- The connection window stays open 15 minutes and keeps one session per browser and email

## [1.1.1] - 2026-12-12

### Fixed

- Video length could silently stay at the wrong value: after jumping the Length slider to its start, the code read the label before Flow redrew it, saw the old length and stopped (a 10-second request came out 3 seconds long). The slider now moves by an exact number of steps, and generation stops unless both the slider's value and its label show the requested length

## [1.1.0] - 2026-12-12

Verified end to end on the new flow.google.com with Omni 1.2 Flash (videos) and Nano Banana 3 (images).

### Added

- Video length: `durationSeconds` now sets Flow's Length slider (Omni Flash offers 3–15 seconds), and `flow_inspect_account` reports the lengths the account offers
- Windows installer: `-Browser` to run Flow in Brave, Edge or another Chromium (`FLOW_MCP_BROWSER_EXECUTABLE`), and registration in `~\.claude.json` when only the Claude desktop app is installed
- Step-by-step install and usage lesson with first requests and a troubleshooting table in `INSTALL.md` and `README.bn.md`

### Fixed

- Google Flow moved from `labs.google/fx/tools/flow` to `flow.google.com` (the old address redirects). Flow pages and project workspaces are now recognised on both sites, so account connection no longer stops at "Flow opened its public landing page"
- Flow Agent settings: find the new "Agent settings" button (`settings_2` icon) and the "Confirm before generating" Always/Never toggles, which save on click and close with Back
- Prompt box without Flow Agent: set Image/Video, aspect ratio, model family and output count in the new prompt-box settings (mode chosen by its icon), find "Start generation", and send the prompt without the agent-only "Create exactly N" prefix
- Generated videos on flow.google.com appear as gallery thumbnails instead of `<video>` elements: detect them by their video hotbar and download the original size through the tile's Download menu
- Generated images are detected the same way (image hotbar) and downloaded at original size through the Download menu, which lists sizes such as "2K Original size"
- Image aspect ratios in Flow's ratio menu ("4:5 Portrait") are matched by their ratio label
- A tile's long-press menu left a full-page backdrop that blocked the next click; it is now dismissed after inspecting, downloading, and before configuring a generation
- A job whose download failed part-way stayed at `downloading`; `flow_job_status` now retries the download for the same assets (no credits)

## [1.0.0] - 2026-12-10

First DevGhor Flow Master release, combining ideas from three MIT projects (see NOTICE.md).

### Added

- Two-step spending: `flow_prepare_video`, `flow_prepare_image`, `flow_prepare_upscale` (free) and `flow_confirm` (the only tool that spends credits, idempotent per preparation)
- `policy.json` with per-account daily limits, max outputs per request, optional estimated-credit cap, preparation expiry and duplicate window
- `ledger.jsonl` spend ledger with refunds for runs that never reached Flow
- `flow_usage`, `flow_get_policy`, `flow_list_jobs`
- `flow_review_video`: FFmpeg contact sheet plus duration and aspect check
- Bangla README (`README.bn.md`) and Windows installer for Claude Code (`scripts/install-windows.ps1`)

### Changed

- `flow_generate_video`, `flow_generate_image` and `flow_upscale_video` are replaced by the prepare/confirm pair
- Renamed to DevGhor Flow Master; data directory is now `devghor-flow-master`; the extension is DevGhor Flow Login Bridge

### Fixed

- A missing or broken browser executable no longer crashes the whole MCP server
- Test command works on every shell (Windows and Linux)

### Security

- Updated dependencies to clear all `npm audit` advisories (MCP SDK 1.32, zod 4.6 and transitive packages)
- Node.js 22 or newer is now required (Node.js 20 is end-of-life)

## [0.2.3] - 2026-07-19

### Fixed

- Every generation now persists Flow Agent's language-independent `AUTO_APPROVE` setting inside the isolated managed Chromium profile
- The MCP saves the preference, reopens Agent settings, and verifies that **Never ask before generating** actually persisted before submission
- If Flow still exposes an approval card, the MCP selects the final persistent **Approve and don't ask again** action instead of the one-time approval
- Individual asset `/edit/...` URLs are canonicalized back to their project workspace before generation so Agent settings are always reachable
- Agents are explicitly prohibited from handling Flow approval UI or asking users to interact with the hidden managed browser

## [0.2.2] - 2026-07-19

### Fixed

- Video readiness now verifies the exact generated media URL instead of requiring hidden Flow `<video>` elements to preload metadata
- Initial generation waits are bounded to 20 seconds; queued work returns a persistent `processing` job so later account operations are not blocked indefinitely
- Status polling finalizes downloads already authorized by the original generation request
- Original media downloads use the tracked asset URL directly, eliminating gallery visibility, ordering, localization, and context-menu failure modes
- Multiple MCP processes now reuse a shared per-account Chromium CDP session and coordinate account operations across Antigravity chats
- `flow_begin_account_connection` refuses unnecessary onboarding when a verified default account already exists
- Failed new account connections remove their temporary account record instead of accumulating misleading entries

### Agent contract

- A `processing` generation must be polled with the same job ID and must never be resubmitted merely because Flow queued it
- `flow_list_accounts` exposes explicit `readyForGeneration` and `connectionRequired` booleans

## [0.2.1] - 2026-07-19

### Fixed

- Replaced positional “last gallery item” downloads with exact per-job asset identity tracking
- Generation now snapshots pre-existing media, records only newly created asset identities, and carries them through status, upscale, and download operations
- Multi-output jobs wait for the requested number of new, ready assets instead of accepting the first count increase
- Missing or ambiguous asset identities fail closed instead of downloading an unrelated older asset
- Added regression tests for reordered galleries, durable URL matching, and ambiguous identity rejection

## [0.2.0] - 2026-07-19

### Added

- Supported `npm run setup:antigravity` installer using Antigravity's official global stdio MCP config structure
- Hard installer contract in `AGENTS.md` and a complete numbered first-run guide in `INSTALL.md`
- `flow_help` for natural-language capability explanations and concrete request examples
- `flow_begin_account_connection`, which returns extension instructions immediately and forces the agent to stop for user action
- `flow_complete_account_connection`, which runs only after the extension session has been sent
- Bridge arming so the extension targets the MCP instance that requested account connection when multiple local clients are running
- Clean-install tests for config preservation, absolute stdio paths, scratch-directory refusal, and untouched browser configuration

### Changed

- Removed the blocking `flow_connect_account` tool to prevent agents from hiding a required extension click inside a five-minute tool call
- Flow Login Bridge now tells the user to return to the agent after the session is sent, before the temporary account chooser step
- Installer validation refuses modified tracked source and disposable Antigravity scratch clones
- Installer runs `npm ci`, all 25 tests, package dry-run validation, and normal system-browser detection before changing MCP config

### Installer rules

- No source patches during installation
- No `npx playwright install chromium`
- No generated MCP schema files
- No speculative browser flags or remote-debugging setup
- No replacement of unrelated MCP config entries

## [0.1.1] - 2026-07-19

### Fixed

- Added MCP initialization instructions that require agents to use `flow_*` tools exclusively and prohibit generic browser/computer-use fallback on the Flow website
- Distinguished an authenticated Google identity from an available Flow generation workspace
- Detects the public/marketing Flow page structurally and fails with `flow_access_unavailable` before searching, scrolling, or configuring generation controls
- Tracks `unverified`, `connected`, `needs_reconnect`, and `access_unavailable` account states
- Makes the most recently verified connection the default and prevents stale or unverified profiles from starting generation
- Allows account IDs to be omitted so agents use the verified default instead of guessing
- Added explicit agent next-action guidance to account and capability responses
- Added regression coverage for landing-page classification, verified defaults, unavailable accounts, MCP server instructions, and generation tool schemas
- Documented a stable Antigravity installation path so MCP entrypoints are not lost when its scratch directory is cleaned

## [0.1.0] - 2026-07-19

### Added

- Local stdio MCP server with nine Flow tools
- Flow Login Bridge extension for reusing existing Chromium Google accounts
- Isolated persistent sessions and queues for multiple accounts
- Live, language-independent model, ratio, output-count, duration, and asset-option discovery
- Normalized IDs for Omni Flash, Veo, and Nano Banana model families
- Credit-confirmation gates for generation and upscaling
- Persistent generation jobs with status polling
- Structural detection of preview, original, available upscale, and unavailable/upgrade-only choices
- Browser download capture with `.flow.json` manifests, SHA-256, and optional FFprobe metadata
- Codex, Antigravity, generic MCP, and Remotion documentation
- Windows/Linux CI across Node.js 20 and 24

### Live validation

- Existing-account connection from normal Chromium
- Spanish-language Flow capability discovery
- Real Omni Flash 16:9 video generation
- Persistent queue polling and original-resolution video download
- H.264, duration, and resolution validation through FFprobe

### Known limitations

- Google Flow UI automation can require selector updates when the website changes
- Browser extension installation currently uses developer-mode “Load unpacked” setup
- Live image, reference-file, upscale-download, macOS/Linux browser, and multi-account concurrency paths need broader opt-in validation

[0.1.0]: https://github.com/miyakejima/google-flow-mcp/releases/tag/v0.1.0
[0.1.1]: https://github.com/miyakejima/google-flow-mcp/releases/tag/v0.1.1
[0.2.0]: https://github.com/miyakejima/google-flow-mcp/releases/tag/v0.2.0
[0.2.1]: https://github.com/miyakejima/google-flow-mcp/releases/tag/v0.2.1
[0.2.2]: https://github.com/miyakejima/google-flow-mcp/releases/tag/v0.2.2
[0.2.3]: https://github.com/miyakejima/google-flow-mcp/releases/tag/v0.2.3
