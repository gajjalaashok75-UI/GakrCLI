# Development Guide

## Prerequisites

- Node.js 18+
- npm
- VS Code
- GakrCLI root checkout (for CLI integration)
- Git for Windows (only needed to run the PTY tests on Windows)

## Setup

```bash
# Clone
git clone https://github.com/gajjalaashok75-UI/gakrcli-vscode
cd gakrcli-vscode

# Install dependencies
npm install
cd webview && npm install && cd ..

# Build
npm run build
```

## Development Workflow

### Watch Mode

```bash
npm run watch
```

Press `F5` in VS Code to launch an Extension Development Host. Changes to source files trigger auto-rebuild.

### Build Commands

```bash
npm run build          # Full build (extension + webview)
npm run build:extension  # Extension host only
npm run build:webview    # Webview UI only
npm run watch            # Development watch mode
npm run lint             # ESLint over src/ and webview/src/
```

### Testing

```bash
npm test              # Run test suite
npm run test:watch    # Watch mode
```

The PTY tests drive a real terminal, so they need a POSIX shell: `/bin/sh` on Linux and macOS, or the `bash.exe` that ships with Git for Windows. Without one the PTY suites are skipped rather than failed, and output assertions ignore the escape sequences ConPTY emits.

## Project Structure

```
gakrcli-vscode/
├── src/                    # Extension host source (TypeScript)
│   ├── extension.ts        # Entry point
│   ├── terminal/           # PTY session, provider, protocol, launch
│   ├── settings/           # CLI executable resolution
│   └── mcp/                # IDE tools server + lockfile
├── webview/                # React + xterm.js terminal UI
│   └── src/terminal/
│       ├── TerminalApp.tsx # xterm surface
│       ├── keymap.ts       # Keystroke translation
│       └── theme.ts        # Theme sync
├── dist/                   # Build output
│   ├── extension.js
│   └── webview/
├── docs/                   # Documentation
└── package.json
```

## Key Source Files

| File | Purpose |
|---|---|
| `src/extension.ts` | Extension entry point: registers the terminal view, commands, config listener, MCP IDE server, install check |
| `src/terminal/terminalViewProvider.ts` | `WebviewViewProvider` — builds the nonce-CSP HTML and brokers PTY ↔ webview traffic |
| `src/terminal/ptySessionManager.ts` | Creates, tracks, and terminates `node-pty` sessions |
| `src/terminal/cliLaunch.ts` | Builds the spawn spec (executable, heap flags, args, cwd) |
| `src/terminal/cliDetection.ts` | Runs `--version` to tell "missing" apart from "crashed" |
| `src/terminal/protocol.ts` | Message contract and validators |
| `src/terminal/htmlGenerator.ts` | CSP nonce generation |
| `src/settings/cliExecutable.ts` | Parses `gakrcliProcessWrapper` into executable + args |
| `src/mcp/mcpIdeServer.ts` | IDE tools server and `~/.gakrcli/ide` lockfile |
| `webview/src/terminal/TerminalApp.tsx` | xterm.js surface |
| `webview/src/terminal/keymap.ts` | Keystroke translation |
| `webview/src/terminal/theme.ts` | VS Code theme → xterm theme |

## Adding a Feature

1. **Decide where it belongs.** Almost everything belongs in the **CLI**. The extension only renders bytes and forwards keystrokes — if a feature needs new UI, it is a CLI feature.
2. **Host changes**: edit `src/extension.ts` or a module under `src/terminal/`. New webview messages go in `src/terminal/protocol.ts`, including a validator branch.
3. **Webview changes**: edit `webview/src/terminal/`. There is one entry (`terminal.html`), so the bundle stays self-contained for the nonce CSP.
4. **Build**: `npm run build` runs esbuild for the host and Vite for the webview.
5. **Test**: `npm test` runs Vitest.
6. **Package**: `npm run package` creates the `.vsix`.

## Packaging

```bash
npm run build
npm run package
```

Creates `gakrcli-vscode-<version>.vsix` in the project root. See [PUBLISHING.md](PUBLISHING.md) for publishing to the marketplace.

## Architecture Overview

The extension is a 3-layer architecture:

1. **Webview** (React + xterm.js) — renders PTY output, sends keystrokes
2. **Extension Host** (TypeScript) — owns the PTY, VS Code integration, IDE tools server
3. **CLI** (child process, real TTY) — AI orchestration, tools, providers, permissions

See [ARCHITECTURE.md](ARCHITECTURE.md) for details.
