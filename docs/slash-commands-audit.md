# GakrCLI Slash Commands — Audit Report

_Generated 2026-12-19 from `src/commands.ts` registry + `scripts/build.ts` feature-flag map._

## Overview

| Metric | Count |
|---|---|
| Registered built-in commands (default build, no `USER_TYPE=ant`) | 129 entries / 125 unique names |
| Registered built-in commands with `USER_TYPE=ant` | 145 entries |
| Additional ANT-only registered commands | 16 |
| Stub modules dropped by `isCommand` (no `type`, `isEnabled: () => false`) | 7 |
| Feature flags that gate command registration or enablement | 24 |
| Feature flags in `scripts/build.ts` | 103 (`true`×72 · `false`×31) |
| Command types (default build entries) | `local-jsx`×79, `local`×39, `prompt`×11 |
| Orphan command modules in `src/commands/` (not in `COMMANDS`) | 4 |

Four names have two registry entries: `/context`, `/request-size`, `/extra-usage`, and `/tui`. Each pair has one interactive (`local-jsx`) entry and one non-interactive (`local`) entry. Only the entry that matches the session type is enabled.

## What "internal", "external", and "ANT-only" mean

These three terms describe **where a command comes from** and **who can see it**. They are not the same thing.

### Internal commands (built-ins)

An **internal command** is a module that ships inside this repository under `src/commands/` and is listed in the `COMMANDS` array in `src/commands.ts`. The CLI owns its code, loads it as part of the bundle, and registers it directly. All commands in the "All built-in commands" table below are internal commands.

### External commands

An **external command** is not in the built-in `COMMANDS` array. It is loaded at runtime from a source outside the core registry by `getCommands()` in `src/commands.ts`. Sources:

- **Bundled skills** — registered at startup by `initBundledSkills()` in `src/skills/bundled/index.ts` (`source: 'builtin'` / `loadedFrom: 'bundled'`).
- **Built-in plugins** — skills from built-in plugins, via `getBuiltinPluginSkillCommands()` (currently the `karpathy-guidelines` plugin).
- **Skill directories** — user/project skills loaded from disk by `getSkillDirCommands()` (`loadedFrom: 'skills'`).
- **Plugin commands and plugin skills** — loaded from installed plugins by `getPluginCommands()` and `getPluginSkills()` (`source: 'plugin'`).
- **Workflow scripts** — workflow-backed commands from `.gakrcli/workflows/` via `getWorkflowCommands()` when `WORKFLOW_SCRIPTS` is true (`kind: 'workflow'`).
- **MCP prompts/skills** — prompt-type commands loaded from MCP servers (`loadedFrom: 'mcp'`), exposed to the model through `getMcpSkillCommands()` when `MCP_SKILLS` is true.
- **Legacy user/project command files** — old `commands/` folders shown as `loadedFrom: 'commands_DEPRECATED'`.

External commands merge with the built-ins in `getCommands()` in this order: bundled skills, built-in plugin skills, skill directories, workflow commands, plugin commands, plugin skills, then built-in commands. Dynamic skills discovered during a session are inserted before the built-ins. External commands go through the same `meetsAvailabilityRequirement()` and `isCommandEnabled()` filters. The UI adds a source label for them, for example `(bundled)`, `(plugin-name)`, `(workflow)`, or the source directory name.

### ANT-only commands

"ANT" is the internal user type. Commands marked **ANT-only** are registered only when **both** of these are true:

- `process.env.USER_TYPE === 'ant'`
- `process.env.IS_DEMO` is not set

They live in `INTERNAL_ONLY_COMMANDS` in `src/commands.ts`. Normal users never receive them in the registry. Two more commands, `/files` and `/tag`, are in the normal registry but have `isEnabled: () => process.env.USER_TYPE === 'ant'`, so they also appear only for ANT users. `INTERNAL_ONLY_COMMANDS` comment in the source also says these commands are eliminated from the external build.

### Status legend

- **ON (flag)** — the module is loaded only when the named build flag is true in `scripts/build.ts`, and the current value is true.
- **OFF (flag)** — gated by a build flag whose value is false; the module is not registered in the built CLI.
- **runtime:\<condition\>** — registered when the `COMMANDS` array is built, but the spread depends on a runtime condition (for example `!isUsing3PServices()`, `isBuddyEnabled()`).
- **always** — no registration-time gate. The command may still be hidden by `availability`, `isEnabled()`, or `isHidden` at display time (see "Runtime conditions" below).
- **stub** — placeholder object with `name: 'stub'` and `isEnabled: () => false`. It fails `isCommand()` because it has no `type`, so it is dropped from `COMMANDS`.

## All built-in commands (default build)

The 129 entries returned by `COMMANDS()` with the current `scripts/build.ts` flag values and without `USER_TYPE=ant`.

| # | Command | Type | Aliases | Status | Gate | Description |
|---|---|---|---|---|---|---|
| 1 | /add-dir | local-jsx | — | always | — | Add a new working directory |
| 2 | /advisor | local | — | always | — | Configure the advisor model |
| 3 | /agents | local-jsx | — | always | — | Manage agent configurations |
| 4 | /auto-fix | prompt | — | always | — | Configure auto-fix: run lint/test after AI edits |
| 5 | /autonomy | local-jsx | — | always | — | Inspect automatic autonomy runs recorded for proactive ticks and scheduled tasks |
| 6 | /benchmark | local | — | always | — | Benchmark OpenAI-compatible model throughput |
| 7 | /branch | local-jsx | /fork | always | — | Create a branch of the current conversation at this point |
| 8 | /bughunter | prompt | — | always | — | Systematic four-phase bug hunt: map → hunt → skeptic pass → fix proposals |
| 9 | /bughunter-perf | prompt | — | always | — | Performance-focused bug hunt: hot-path complexity, sync I/O, leaks, N+1 queries |
| 10 | /bughunter-security | prompt | — | always | — | Security-focused bug hunt: exploit-driven, OWASP-aligned, confidence ≥ 8 |
| 11 | /btw | local-jsx | — | always | — | Ask a quick side question without interrupting the main conversation |
| 12 | /cache-probe | local | — | always | — | Send identical requests to test prompt caching (results in debug log) |
| 13 | /cache-stats | local | — | always | — | Show per-turn and session cache hit/miss stats (works across all providers) |
| 14 | /cd | local | — | always | — | Change working directory |
| 15 | /chrome | local-jsx | — | always | — | GakrCLI in Chrome (Beta) settings |
| 16 | /clear | local | /reset, /new | always | — | Clear conversation history and free up context |
| 17 | /clear-context-window | local | — | always | — | Clear session-scoped context window overrides |
| 18 | /color | local-jsx | — | always | — | Set the prompt bar color for this session |
| 19 | /compact | local | — | always | — | Clear conversation history but keep a summary in context. Optional: /compact [instructions for summarization] |
| 20 | /commit-message | local | — | always | — | Configure commit attribution text |
| 21 | /config | local-jsx | /settings | always | — | Open config panel |
| 22 | /continue | local-jsx | — | always | — | Continue the current task |
| 23 | /copy | local-jsx | — | always | — | Copy GakrCLI's last response to clipboard (or /copy N for the Nth-latest) |
| 24 | /desktop | local-jsx | /app | always | — | Continue the current session in GakrCLI Desktop |
| 25 | /context (interactive) | local-jsx | — | always | — | Visualize current context usage as a colored grid |
| 26 | /context (non-interactive) | local | — | always | — | Show current context usage |
| 27 | /cost | local | — | always | — | Show the total cost and duration of the current session |
| 28 | /ctx | local | /ctx_viz, /context-viz | always | — | Show context window usage and token breakdown |
| 29 | /diff | local-jsx | — | always | — | View uncommitted changes and per-turn diffs |
| 30 | /diagnostics | local | — | always | — | Show available LSP diagnostics already captured for this session |
| 31 | /dream | prompt | — | always | — | Run memory consolidation — synthesize recent sessions into durable memories |
| 32 | /doctor | local-jsx | — | always | — | Diagnose and verify your GakrCLI installation and settings |
| 33 | /effort | local-jsx | — | always | — | Set effort level for model usage |
| 34 | /exit | local-jsx | /quit | always | — | Exit the REPL |
| 35 | /fast | local-jsx | — | always | — | Toggle fast mode (Opus 4.6 only) |
| 36 | /files | local | — | always | — | List all files currently in context |
| 37 | /heapdump | local | — | always | — | Dump the JS heap to ~/Desktop |
| 38 | /help | local-jsx | — | always | — | Show help and available commands |
| 39 | /ide | local-jsx | — | always | — | Manage IDE integrations and show status |
| 40 | /init | prompt | — | always | — | Initialize a new project instruction file with codebase documentation |
| 41 | /keybindings | local | — | always | — | Open or create your keybindings configuration file |
| 42 | /lang | local-jsx | — | always | — | Set display language (en/zh/auto) |
| 43 | /lsp | local | — | always | — | Inspect and set up Language Server Protocol code intelligence |
| 44 | /install-github-app | local-jsx | — | always | — | Set up GakrCLI GitHub Actions for a repository |
| 45 | /install-slack-app | local | — | always | — | Install the GakrCLI Slack app |
| 46 | /mcp | local-jsx | — | always | — | Manage MCP servers |
| 47 | /memory | local-jsx | — | always | — | Edit GakrCLI memory files |
| 48 | /mobile | local-jsx | /ios, /android | always | — | Show QR code to download the GakrCLI mobile app |
| 49 | /model | local-jsx | — | always | — | Set the AI model for GakrCLI (currently qwen/qwen4-35b-a3b) |
| 50 | /mode | local-jsx | — | always | — | Switch interaction mode (default, gentle, sharp, workhorse, token-saver, super-ai) |
| 51 | /onboard-github | local-jsx | /onboarding-github, /onboardgithub, /onboardinggithub | always | — | Interactive setup for GitHub Copilot: OAuth device login stored in secure storage |
| 52 | /output-style | local-jsx | — | always | — | Deprecated: use /config to change output style |
| 53 | /remote-env | local-jsx | — | always | — | Configure the default remote environment for teleport sessions |
| 54 | /plugin | local-jsx | /plugins, /marketplace | always | — | Manage GakrCLI plugins |
| 55 | /provider | local-jsx | — | always | — | Manage API provider profiles |
| 56 | /pr-comments | prompt | — | always | — | Get comments from a GitHub pull request |
| 57 | /release-notes | local | — | always | — | View release notes |
| 58 | /replay | local-jsx | — | always | — | Replay a session showing tool execution timeline |
| 59 | /repomap | local | — | always | — | Show or configure the repository structural map (codebase intelligence) |
| 60 | /reload-plugins | local | — | always | — | Activate pending plugin changes in the current session |
| 61 | /recap | local | /away, /catchup | always | — | Generate a one-line session recap now |
| 62 | /reload-skills | local | — | always | — | Rescan skill directories for new or changed skills |
| 63 | /rename | local-jsx | — | always | — | Rename the current conversation |
| 64 | /request-size (interactive) | local-jsx | — | always | — | Show estimated request context load and top contributors |
| 65 | /request-size (non-interactive) | local | — | always | — | Show estimated request context load and top contributors |
| 66 | /resume | local-jsx | — | always | — | Resume a previous conversation |
| 67 | /focus | local | — | always | — | Toggle focus view, fullscreen only (see /tui fullscreen). Hides earlier turns; keeps the latest prompt, tool summary, failures and response |
| 68 | /session | local-jsx | /remote | always | — | Show remote session URL and QR code |
| 69 | /sessions | local-jsx | — | always | — | List saved conversations to resume or delete them |
| 70 | /set-context-window | local | — | always | — | Set a session-scoped context window override for a model |
| 71 | /skills | local-jsx | — | always | — | List available skills |
| 72 | /smartroute | local | — | always | — | Configure smart auto-routing (experimental): route simple turns to your configured simple model |
| 73 | /skill-learning | local-jsx | — | always | — | Manage skill learning (observe, analyze, evolve) |
| 74 | /skill-search | local-jsx | — | always | — | Control automatic skill matching during conversations |
| 75 | /skill-store | local-jsx | /ss, /cloud-skills | always | — | Browse and install remote skills from the Anthropic skill marketplace. Requires GakrCLI Pro/Max/Team subscription. |
| 76 | /stats | local-jsx | — | always | — | Show your GakrCLI usage statistics and activity |
| 77 | /status | local-jsx | — | always | — | Show GakrCLI status including version, model, account, API connectivity, and tool statuses |
| 78 | /statusline | prompt | — | always | — | Set up GakrCLI's status line UI |
| 79 | /stickers | local | — | always | — | Order GakrCLI stickers |
| 80 | /summary | local | — | always | — | Generate and display a session summary |
| 81 | /tag | local-jsx | — | always | — | Toggle a searchable tag on the current session |
| 82 | /scroll-speed | local | — | always | — | Set mouse wheel scroll speed |
| 83 | /theme | local-jsx | — | always | — | Change the theme |
| 84 | /logo | local-jsx | — | always | — | Change the startup logo color scheme (current: Ember (default)) |
| 85 | /feedback | local-jsx | /bug | always | — | Submit feedback about GakrCLI |
| 86 | /goal | local | — | always | — | Set and manage a session completion goal |
| 87 | /review | prompt | — | always | — | Review a pull request |
| 88 | /ultrareview | local-jsx | — | always | — | ~10–20 min · Finds and verifies bugs in your branch. Runs in GakrCLI on the web. See https://code.gakrcli.com/docs/en/gakrcli-code-on-the-web |
| 89 | /rewind | local | /checkpoint | always | — | Restore the code and/or conversation to a previous point |
| 90 | /security-review | prompt | — | always | — | Complete a security review of the pending changes on the current branch |
| 91 | /terminal-setup | local-jsx | — | always | — | Install Shift+Enter key binding for newlines |
| 92 | /update | local-jsx | — | always | — | Update GakrCLI to the latest version |
| 93 | /extra-usage (interactive) | local-jsx | — | always | — | Configure extra usage to keep working when limits are hit |
| 94 | /extra-usage (non-interactive) | local | — | always | — | Configure extra usage to keep working when limits are hit |
| 95 | /rate-limit-options | local-jsx | — | always | — | Show options when rate limit is reached |
| 96 | /usage | local-jsx | — | always | — | Show token usage on this machine and plan usage limits |
| 97 | /insights | prompt | — | always | — | Generate a report analyzing your GakrCLI sessions |
| 98 | /web-tools | local-jsx | — | always | — | Configure web search, fetch, image, and video providers |
| 99 | /vim | local | — | always | — | Toggle between Vim and Normal editing modes |
| 100 | /wiki | local-jsx | — | always | — | Initialize and inspect the GakrCLI project wiki |
| 101 | /web-setup | local-jsx | — | ON (flag) | `CCR_REMOTE_SETUP`→true | Setup GakrCLI on the web (requires connecting your GitHub account) |
| 102 | /fork | local-jsx | — | ON (flag) | `FORK_SUBAGENT`→true | Fork the current session into a new sub-agent |
| 103 | /buddy | local-jsx | — | runtime:buddy | `isBuddyEnabled()`→true | Hatch, pet, and manage your GakrCLI companion |
| 104 | /poor | local | — | ON (flag) | `POOR`→true | Toggle poor mode — disable extract_memories and prompt_suggestion to save tokens |
| 105 | /daemon | local-jsx | — | ON (flag) | `DAEMON`→true · `BG_SESSIONS`→true | Manage background sessions and daemon |
| 106 | /monitor | local-jsx | — | ON (flag) | `MONITOR_TOOL`→true | Start a background shell monitor (Shift+Down to view) |
| 107 | /coordinator | local-jsx | — | ON (flag) | `COORDINATOR_MODE`→true | Toggle coordinator (multi-worker) mode |
| 108 | /force-snip | local | — | ON (flag) | `HISTORY_SNIP`→true | Force snip conversation history at current point |
| 109 | /proactive | local-jsx | — | ON (flag) | `PROACTIVE`→true · `KAIROS`→true | Toggle proactive (autonomous) mode |
| 110 | /brief | local-jsx | — | ON (flag) | `KAIROS`→true · `KAIROS_BRIEF`→false | Toggle brief-only mode |
| 111 | /assistant | local-jsx | — | ON (flag) | `KAIROS`→true | Open the Kairos assistant panel |
| 112 | /remote-control | local-jsx | /rc | ON (flag) | `BRIDGE_MODE`→true | Connect this terminal for remote-control sessions |
| 113 | /remote-control-server | local-jsx | /rcs | ON (flag) | `DAEMON`→true · `BRIDGE_MODE`→true | Start a persistent Remote Control server (daemon) that accepts multiple sessions |
| 114 | /voice | local-jsx | — | ON (flag) | `VOICE_MODE`→true | Voice settings |
| 115 | /think-back | local-jsx | — | always | — | Your 2025 GakrCLI Year in Review |
| 116 | /thinkback-play | local | — | always | — | Play the thinkback animation |
| 117 | /permissions | local-jsx | /allowed-tools | always | — | Manage allow & deny tool permission rules |
| 118 | /plan | local-jsx | — | always | — | Enable plan mode or view the current session plan |
| 119 | /privacy-settings | local-jsx | — | always | — | View and update your privacy settings |
| 120 | /hooks | local-jsx | — | always | — | View hook configurations for tool events |
| 121 | /export | local-jsx | — | always | — | Export the current conversation to a file or clipboard |
| 122 | /sandbox | local-jsx | — | always | — | ⚠ sandbox disabled (⏎ to configure) |
| 123 | /logout | local-jsx | — | runtime:!isUsing3PServices | runtime `!isUsing3PServices()` | Sign out from your Anthropic account |
| 124 | /login | local-jsx | — | runtime:!isUsing3PServices | runtime `!isUsing3PServices()` | Sign in with your Anthropic account |
| 125 | /tasks | local-jsx | /bashes | always | — | List and manage background tasks |
| 126 | /todos | local | — | always | — | List current todo items |
| 127 | /workflows | local-jsx | — | ON (flag) | `WORKFLOW_SCRIPTS`→true | Manage workflow scripts |
| 128 | /tui (interactive) | local-jsx | — | always | — | Switch display mode (fullscreen or inline). Subcommands: status, on/off, fullscreen/inline |
| 129 | /tui (non-interactive) | local | — | always | — | Switch display mode (fullscreen or inline). Subcommands: status, on, off |

## Commands disabled by build flags (flag OFF)

These modules exist in `src/commands/` but are not registered in the current build because their gate evaluates to false:

| Command | Type | Gate | Description |
|---|---|---|---|
| /local-memory | local-jsx | `LOCAL_MEMORY`→false | Manage local memory stores for notes and context. Stored in ~/.gakrcli/local-memory/ — no API key required. |
| /local-vault | local-jsx | `LOCAL_VAULT`→false | Manage local encrypted secrets. Stored in OS keychain or encrypted file fallback — no API key required. |
| /job | local-jsx | `TEMPLATES`→false | Manage template jobs |
| /torch | local-jsx | `TORCH`→false | [INTERNAL] Development debug command (reserved) |
| /peers | local | `UDS_INBOX`→false | List connected GakrCLI peers |
| /attach | local | `UDS_INBOX`→false | Attach to a sub GakrCLI CLI instance via named pipe |
| /detach | local | `UDS_INBOX`→false | Detach from a sub CLI (or all connected subs) |
| /send | local | `UDS_INBOX`→false | Send a message to a connected sub CLI |
| /pipes | local | `UDS_INBOX`→false | Inspect pipe registry state and toggle the pipe selector |
| /pipe-status | local | `UDS_INBOX`→false | Show current pipe connection status |
| /history | local | `UDS_INBOX`→false | View session history of a connected sub CLI |
| /claim-main | local | `UDS_INBOX`→false | Claim main role for this machine (overrides current main machine) |

ANT-only flag-gated modules with a false flag:

| Command | Type | Gate | Description |
|---|---|---|---|
| /subscribe-pr | text | `KAIROS_GITHUB_WEBHOOKS`→false | Subscribe to GitHub PR activity (comments, CI, reviews) |

## Commands enabled by flag (flag ON)

Registration-time feature-gated modules whose flags are true in the current build:

| Command | Type | Gate | Description |
|---|---|---|---|
| /web-setup | local-jsx | `CCR_REMOTE_SETUP`→true | Setup GakrCLI on the web (requires connecting your GitHub account) |
| /fork | local-jsx | `FORK_SUBAGENT`→true | Fork the current session into a new sub-agent |
| /poor | local | `POOR`→true | Toggle poor mode — disable extract_memories and prompt_suggestion to save tokens |
| /daemon | local-jsx | `DAEMON`→true · `BG_SESSIONS`→true | Manage background sessions and daemon |
| /monitor | local-jsx | `MONITOR_TOOL`→true | Start a background shell monitor (Shift+Down to view) |
| /coordinator | local-jsx | `COORDINATOR_MODE`→true | Toggle coordinator (multi-worker) mode |
| /force-snip | local | `HISTORY_SNIP`→true | Force snip conversation history at current point |
| /proactive | local-jsx | `PROACTIVE`→true · `KAIROS`→true | Toggle proactive (autonomous) mode |
| /brief | local-jsx | `KAIROS`→true · `KAIROS_BRIEF`→false | Toggle brief-only mode |
| /assistant | local-jsx | `KAIROS`→true | Open the Kairos assistant panel |
| /remote-control | local-jsx | `BRIDGE_MODE`→true | Connect this terminal for remote-control sessions |
| /remote-control-server | local-jsx | `DAEMON`→true · `BRIDGE_MODE`→true | Start a persistent Remote Control server (daemon) that accepts multiple sessions |
| /voice | local-jsx | `VOICE_MODE`→true | Voice settings |
| /workflows | local-jsx | `WORKFLOW_SCRIPTS`→true | Manage workflow scripts |

## Runtime-gated registration

These entries are in the `COMMANDS` array only when the condition is true:

| Command | Type | Gate | Description |
|---|---|---|---|
| /buddy | local-jsx | `isBuddyEnabled()` (currently always `true`) | Hatch, pet, and manage your GakrCLI companion |
| /logout | local-jsx | `!isUsing3PServices()` | Sign out from your Anthropic account |
| /login | local-jsx | `!isUsing3PServices()` | Sign in with your Anthropic account |

Note: `/dream` is also runtime-gated at the module level via `isEnabled: () => isAutoMemoryEnabled()` (auto-memory must be enabled).

## Not implemented (stubs)

Seven modules in `INTERNAL_ONLY_COMMANDS` are placeholders named `stub` with `isEnabled: () => false` and no `type`. `COMMANDS().filter(isCommand)` drops them, so they never register. They do **not** work:

| Module id | Registered name | Status |
|---|---|---|
| `backfillSessions` | `stub` | disabled stub — not implemented |
| `goodgakrcli` | `stub` | disabled stub — not implemented |
| `mockLimits` | `stub` | disabled stub — not implemented |
| `resetLimits` | `stub` | disabled stub — not implemented |
| `resetLimitsNonInteractive` | `stub` | disabled stub — not implemented |
| `antTrace` | `stub` | disabled stub — not implemented |
| `oauthRefresh` | `stub` | disabled stub — not implemented |

## Internal-only commands (ANT / dev-only)

Registered only when `process.env.USER_TYPE === 'ant' && !process.env.IS_DEMO`. 16 modules currently register successfully (the 7 stubs above and the flag-off `/subscribe-pr` are excluded):

| # | Command | Type | Description |
|---|---|---|---|
| 1 | /break-cache | local-jsx | Manage prompt-cache breaking. Open actions or run: once, status, always, off |
| 2 | /commit | prompt | Create a git commit |
| 3 | /commit-push-pr | prompt | Commit, push, and open a PR |
| 4 | /issue | local | Create a GitHub issue via gh CLI. Flags: --label <label>, --assignee <user> |
| 5 | /init-verifiers | prompt | Create verifier skill(s) for automated verification of code changes |
| 6 | /bridge-kick | local | Inject bridge failure states for manual recovery testing |
| 7 | /version | local | Print the version this session is running (not what autoupdate downloaded) |
| 8 | /ultraplan | local-jsx | ~10–30 min · GakrCLI on the web drafts an advanced plan you can edit and approve. See https://code.claude.com/docs/en/claude-code-on-the-web |
| 9 | /onboarding | local-jsx | Re-run the first-run setup (theme, trust, model, MCP) |
| 10 | /share | local | Upload the current session log to GitHub Gist. Flags: --public, --private (default), --mask-secrets, --summary-only, --allow-public-fallback |
| 11 | /teleport | local-jsx | Resume a GakrCLI Code session from gakrcli.ai |
| 12 | /perf-issue | local | Capture a performance + token-usage snapshot. Flags: --format=json\|csv\|md (default md) |
| 13 | /env | local | Show current environment, runtime, and feature flags |
| 14 | /debug-tool-call | local | Show the last N tool call pairs (use/result) from the session log |
| 15 | /agents-platform | local-jsx | Manage scheduled remote agents (cron-style triggers) |
| 16 | /autofix-pr | local-jsx | Auto-fix CI failures on a pull request |

Also `/files` and `/tag` are in the normal registry but disabled for non-ANT users by `isEnabled: () => process.env.USER_TYPE === 'ant'`.

## Feature flags that gate commands (source: `scripts/build.ts`)

All 103 flags exist in the `featureFlags` map (72 `true`, 31 `false`). These are the ones that affect command registration or command availability:

| Flag | Build value | Gated command(s) | build.ts comment |
|---|---|---|---|
| `AUTOFIX_PR` | `true` | /autofix-pr (ANT-only; `isEnabled`) | /autofix-pr command |
| `BG_SESSIONS` | `true` | /daemon | Local detached background sessions |
| `BRIDGE_MODE` | `true` | /remote-control, /remote-control-server | Remote desktop bridge via CCR infrastructure |
| `CCR_REMOTE_SETUP` | `true` | /web-setup | PATCHED: Enable remote setup command |
| `COORDINATOR_MODE` | `true` | /coordinator | Multi-agent coordinator with worker delegation |
| `DAEMON` | `true` | /daemon, /remote-control-server | Background daemon process (stubbed in open build) |
| `EXPERIMENTAL_SKILL_SEARCH` | `true` | /skill-search (`isEnabled` compiled-in) | Trigger-based skill search (DiscoverSkillsTool) |
| `FORK_SUBAGENT` | `true` | /fork | Implicit context-forking when omitting subagent_type |
| `HISTORY_SNIP` | `true` | /force-snip | Model-callable snip tool for context management |
| `KAIROS` | `true` | /proactive, /brief, /assistant, bundled /dream skill | Persistent assistant/session mode (cloud backend) |
| `KAIROS_BRIEF` | `false` | /brief (KAIROS already enables it) | Brief mode toggle (KAIROS sub-feature) |
| `KAIROS_GITHUB_WEBHOOKS` | `false` | /subscribe-pr (ANT-only) | GitHub webhook PR subscription (KAIROS sub-feature) |
| `LOCAL_MEMORY` | `false` | /local-memory | Local memory recall tool & command |
| `LOCAL_VAULT` | `false` | /local-vault | Local vault HTTP fetch tool & command |
| `MONITOR_TOOL` | `true` | /monitor | MCP server monitoring/streaming tool |
| `POOR` | `true` | /poor | 穷鬼模式，跳过 extract_memories/prompt_suggestion 减少消耗 |
| `PROACTIVE` | `true` | /proactive | Autonomous agent mode (tick-driven agent, 12/12 tests pass) |
| `SKILL_LEARNING` | `false` | /skill-learning (`isEnabled` compiled-in) | Skill learning system |
| `TEMPLATES` | `false` | /job | Template jobs (new/list/reply subcommands) |
| `TORCH` | `false` | /torch | Torch command (requires external infra) |
| `UDS_INBOX` | `false` | /peers, /attach, /detach, /send, /pipes, /pipe-status, /history, /claim-main | Unix Domain Socket inter-session messaging |
| `ULTRAPLAN` | `true` | /ultraplan (ANT-only) | Ultraplan multi-phase planning system |
| `VOICE_MODE` | `true` | /voice | Voice settings UI (local STT) |
| `WORKFLOW_SCRIPTS` | `true` | /workflows | Workflow scripts (.gakrcli/workflows/ YAML/MD) |

A few flags change command behavior without changing registration: `LAN_PIPES` (`true`, attach/pipes LAN mode), `NEW_INIT` (`true`, /init flow), `CONTEXT_COLLAPSE` (`true`, /context, /ctx), `REACTIVE_COMPACT` (`true`, /compact), `PROMPT_CACHE_BREAK_DETECTION` (`true`, /compact).

## Runtime availability (display-time filters)

`always` means no registration-time gate. After registration, each command passes these checks before it appears in `/help` or the command menu:

1. **`availability`** — `meetsAvailabilityRequirement()` in `src/commands.ts`. `'gakrcli-ai'` requires `isGakrCLIAISubscriber()`. `'console'` requires a direct first-party API customer (not 3P, not gakrcli.ai).
2. **`isEnabled()`** — `isCommandEnabled()` in `src/types/command.ts`. Defaults to `true`.
3. **`isHidden`** — hides the command from the menu; hidden commands can still run if typed, unless also disabled.

Registered commands with non-trivial display conditions:

| Command | Registered name | Runtime condition | Why hidden / gated |
|---|---|---|---|
| /advisor | `advisor` | `isHidden: true`; `isEnabled: canUserConfigureAdvisor()` | hidden; enabled only when the advisor is configurable |
| /assistant | `assistant` | `isHidden: true`; GrowthBook `tengu_kairos_assistant` (default false) | hidden + remote gate off |
| /brief | `brief` | `getBriefConfig().enable_slash_command` | config switch |
| /cache-probe | `cache-probe` | `GAKR_CODE_USE_OPENAI` or `GAKR_CODE_USE_GITHUB` truthy | only for those providers |
| /chrome | `chrome` | `availability: ['gakrcli-ai']` + `!getIsNonInteractiveSession()` | needs GakrCLI AI subscription; interactive only |
| /compact | `compact` | `!DISABLE_COMPACT` | env opt-out |
| /context | `context` (two entries) | interactive entry: `!getIsNonInteractiveSession()`; non-interactive entry: `getIsNonInteractiveSession()` | one variant per session type |
| /desktop | `desktop` (alias `/app`) | `availability: ['gakrcli-ai']` + platform darwin or win32 x64 | subscriber + supported platform |
| /doctor | `doctor` | `!DISABLE_DOCTOR_COMMAND` | env opt-out |
| /dream | `dream` | `isAutoMemoryEnabled()` | auto-memory must be on |
| /extra-usage | `extra-usage` (two entries) | `isExtraUsageAllowed()` + interactive split | subscription/billing + session type |
| /fast | `fast` | `availability: ['gakrcli-ai','console']` + `isFastModeEnabled()` | subscription or direct API + fast mode |
| /feedback | `feedback` (alias `/bug`) | `isEnabled: () => false` | dead — never enabled |
| /files | `files` | `isEnabled: () => process.env.USER_TYPE === 'ant'` | ANT-only |
| /install-github-app | `install-github-app` | `!DISABLE_INSTALL_GITHUB_APP_COMMAND` | env opt-out |
| /install-slack-app | `install-slack-app` | `availability: ['gakrcli-ai']` | subscriber-gated |
| /keybindings | `keybindings` | `isKeybindingCustomizationEnabled()` (GrowthBook gate, default false) | remote gate off |
| /login | `login` | `!isUsing3PServices()` at registration; `!DISABLE_LOGIN_COMMAND` at runtime | 3P providers use their own auth |
| /logout | `logout` | `!isUsing3PServices()` at registration; `!DISABLE_LOGOUT_COMMAND` at runtime | 3P providers use their own auth |
| /mobile | `mobile` (aliases `/ios`, `/android`) | `isEnabled: () => false` | dead — never enabled |
| /privacy-settings | `privacy-settings` | `isConsumerSubscriber()` | subscriber plan |
| /rate-limit-options | `rate-limit-options` | `isHidden: true`; `isGakrCLIAISubscriber()` | subscriber + hidden |
| /recap | `recap` (aliases `/away`, `/catchup`) | GrowthBook `tengu_sedge_lantern` (default true) | remote gate, on by default |
| /remote-control | `remote-control` (alias `/rc`) | `isHidden: true`; `isBridgeEnabled()` | hidden + bridge config |
| /remote-control-server | `remote-control-server` (alias `/rcs`) | `isHidden: true`; `isBridgeEnabled()` | hidden + bridge config |
| /remote-env | `remote-env` | `isGakrCLIAISubscriber() && isPolicyAllowed('allow_remote_sessions')` | subscription + policy |
| /request-size | `request-size` (two entries) | interactive entry: `!getIsNonInteractiveSession()`; non-interactive entry: `getIsNonInteractiveSession()` | one variant per session type |
| /session | `session` (alias `/remote`) | `isHidden: true`; `getIsRemoteMode()` | remote mode only |
| /skill-learning | `skill-learning` | `isSkillLearningCompiledIn()` → `SKILL_LEARNING` is false | compiled out |
| /skill-search | `skill-search` | `isSkillSearchCompiledIn()` → `EXPERIMENTAL_SKILL_SEARCH` is true | compiled in |
| /skill-store | `skill-store` (aliases `/ss`, `/cloud-skills`) | `availability: ['gakrcli-ai']` + `isHidden: true` | subscriber + hidden |
| /tag | `tag` | `isEnabled: () => process.env.USER_TYPE === 'ant'` | ANT-only |
| /think-back | `think-back` | Statsig `tengu_thinkback` | remote gate off by default |
| /thinkback-play | `thinkback-play` | `isHidden: true` + Statsig `tengu_thinkback` | remote gate + hidden |
| /tui | `tui` (two entries) | interactive entry: `!getIsNonInteractiveSession()`; non-interactive entry: `getIsNonInteractiveSession()` | one variant per session type |
| /ultrareview | `ultrareview` | `isUltrareviewEnabled()` | runtime gate |
| /voice | `voice` | `isVoiceGrowthBookEnabled()` | GrowthBook gate |
| /web-setup | `web-setup` | `availability: ['gakrcli-ai']` + GrowthBook `tengu_cobalt_lantern` (default false) + `isPolicyAllowed('allow_remote_sessions')` | subscriber + gate + policy |

Name notes: there is no `/install-github` or `/install-slack` — the registered names are `install-github-app` and `install-slack-app`. There is no `/rate-limit` — it is `rate-limit-options`. `/think-back` uses the module name `thinkback`.

## Orphan modules in `src/commands/` (implemented but NOT registered)

Cross-referencing `src/commands/` against the `COMMANDS` array shows 4 implemented command modules that are never registered. They cannot be invoked and do not appear in `/help`:

| Module | Command name | Type | Status | Notes |
|---|---|---|---|---|
| `artifacts/` | `artifacts` | local-jsx | **orphan** | `isEnabled: () => true`, no availability gate — would work for everyone if added to `COMMANDS` |
| `memory-stores/` | `memory-stores` (aliases `mem`, `mstore`) | local-jsx | **orphan** | `availability: ['gakrcli-ai']`, `isEnabled: () => true`, hidden without workspace API key |
| `schedule/` | `triggers` (alias `cron`) | local-jsx | **orphan** | renamed `schedule` → `triggers` to avoid collision with the bundled `scheduleRemoteAgents` skill; never added to `COMMANDS`; `availability: ['gakrcli-ai']` |
| `vault/` | `vault` (alias `vaults`) | local-jsx | **orphan** | `availability: ['gakrcli-ai']`, `isEnabled: () => true`, hidden without workspace API key |

Other entries in `src/commands/` that are **not** commands (correctly excluded from the registry):

- `_shared/` — shared launch helpers imported by other command modules
- `__tests__/`, `*.test.ts` — test files
- `autonomyPanel.tsx` — UI component lazily loaded by the registered `/autonomy` command
- `createMovedToPluginCommand.ts` — factory used by `bughunter`, `bughunter-perf`, `bughunter-security`, `pr_comments`, `security-review`
- `initMode.ts` — helper for the registered `/init` command
- `insights.ts` — registered via a lazy shim in `commands.ts` (deferred import, not a directory)
- `install.tsx` — used only from the `cli.tsx` native-install flow, intentionally not a slash command
- `review/` — helpers for the registered `/review` and `/ultrareview` commands

## Method

- Registry evaluated from `src/commands.ts` `COMMANDS()` with `scripts/build.ts` feature flags passed as Bun `--feature` values, once without `USER_TYPE=ant` and once with `USER_TYPE=ant`.
- Command metadata (`name`, `aliases`, `type`, `description`, `availability`, `isHidden`, `isEnabled`) read from the evaluated `Command` objects.
- Feature-flag values and comments read from the `featureFlags` map in `scripts/build.ts`.
- External command sources and merge order read from `getCommands()`, `loadAllCommands()`, and `getSkillToolCommands()` in `src/commands.ts` plus the bundled skill/plugin registration files.
- Runtime conditions read from each command module's `isEnabled`, `isHidden`, and `availability` fields. Runtime checks that depend on GrowthBook, Statsig, auth state, or environment variables can differ between sessions.
