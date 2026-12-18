# Architecture

GakrCLI VS Code is a **terminal host** for the [GakrCLI CLI](https://www.npmjs.com/package/@gakr-gakr/gakrcli). The CLI owns all intelligence — tool use, provider routing, MCP, slash commands, sessions. The extension owns exactly one thing: giving that CLI a real terminal inside VS Code.

There is no chat UI. The TUI you see is the CLI's own interface, rendered from its raw terminal output.

## High-Level Overview

```
┌────────────────────────────────────────────────┐
│  Webview (React + xterm.js)                    │
│  ┌────────────────────────────────────────────┐│
│  │  TerminalApp — renders PTY bytes, sends    ││
│  │  keystrokes, resizes, handles copy/paste   ││
│  └───────────────────┬────────────────────────┘│
│                      │ postMessage (nonce CSP) │
├──────────────────────┼─────────────────────────┤
│  Extension Host      │                         │
│  ┌───────────────────▼────────────────────────┐│
│  │  activate()                                ││
│  │  ├─ TerminalViewProvider (webview + HTML)  ││
│  │  ├─ PtySessionManager  (owns the PTY)      ││
│  │  ├─ cliDetection       (is the CLI there?) ││
│  │  ├─ cliLaunch          (node flags, cwd)   ││
│  │  └─ McpIdeServer       (IDE tools lockfile)││
│  └───────────────────┬────────────────────────┘│
│                      │ node-pty (PTY master)   │
├──────────────────────┼─────────────────────────┤
│  GakrCLI CLI (child process, real TTY)         │
│  └─ Tool Execution · Provider Routing · MCP    │
└────────────────────────────────────────────────┘
```

## Why a PTY and not a chat bridge

An earlier design spawned the CLI in `--print` mode and exchanged NDJSON messages, re-rendering the conversation as a React chat UI. That required reimplementing every CLI surface — permissions, diffs, plan review, sessions, slash commands — in the extension, and it drifted from the CLI on every release.

The PTY design inverts that: the extension allocates a real terminal and forwards bytes. Anything the CLI can do in a terminal, it can do here, with no extension change.

## Module responsibilities

| Module | Responsibility |
| --- | --- |
| `src/extension.ts` | Activation: registers the terminal view, commands, config listener, MCP IDE server, and the install check. Holds the module-scoped PTY manager so `deactivate()` can kill the CLI. |
| `src/terminal/terminalViewProvider.ts` | Implements `WebviewViewProvider`. Builds the nonce-CSP HTML, validates inbound messages, brokers PTY ↔ webview traffic. |
| `src/terminal/ptySessionManager.ts` | Creates, tracks, and terminates `node-pty` sessions. Escalates SIGTERM → SIGKILL after a grace period. |
| `src/terminal/cliLaunch.ts` | Resolves the executable and builds the launch spec (Node heap flags, extra args, cwd). |
| `src/terminal/cliDetection.ts` | Runs `--version` to distinguish "not installed" from "crashed on start", since node-pty reports a missing binary as a normal exit. |
| `src/terminal/protocol.ts` | The message contract plus validators. Every message carries a `sessionId` so a stale webview cannot drive a newer session. |
| `src/terminal/htmlGenerator.ts` | Generates the CSP nonce. |
| `src/settings/cliExecutable.ts` | Parses the `gakrcliProcessWrapper` setting, which may be a full command (`node /path/cli.mjs`, `npx gakrcli`) rather than a bare path. |
| `src/mcp/mcpIdeServer.ts` | Serves IDE tools (diagnostics, code execution) over localhost MCP SSE and writes the `~/.gakrcli/ide/<port>.lock` lockfile the CLI discovers. |
| `webview/src/terminal/*` | The xterm.js surface: `TerminalApp`, keymap translation, theme sync. |

## Session lifetime

The PTY lives in the extension host, not the webview. Collapsing the sidebar, switching views, or re-creating the webview never disturbs the running CLI — the webview replays the scrollback buffer on reattach. The CLI process is terminated only by an explicit restart or by extension deactivation.

If the CLI exits on its own (`/exit`, a crash, an unconfigured provider), the manager marks the session `exited`, the host reports that state, and the webview shows an ended banner with a start button. Keystrokes are dropped from that point on rather than sent to a process that no longer exists.

## Resize and replay

Both are deliberately debounced and size-aware:

- A sidebar drag fires dozens of resize events per second and the CLI redraws its whole screen for each one, so the webview waits for the drag to settle, re-fits xterm once, and sends a single resize to the PTY.
- The saved output is replayed at the width that produced it. Replaying at a different width re-wraps every line and leaves the screen full of broken copies of the transcript.

## Trust boundary

The webview is the least trusted component. Inbound messages pass through `parseTerminalToHostMessage`, which drops anything unrecognised or malformed before it can reach the PTY. The HTML allows scripts by nonce only, with no `unsafe-eval` and no external origins.
