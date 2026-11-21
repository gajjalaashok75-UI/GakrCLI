# Usage Guide

## Opening the terminal

The GakrCLI view lives in the sidebar. Open it from the Activity Bar, or:

| Method | Action |
|---|---|
| Command Palette | `GakrCLI: Focus Terminal` |
| Keyboard | `Ctrl+Escape` (`Cmd+Escape` on macOS) |
| Activity Bar | Click the GakrCLI icon |

On VS Code 1.106+ the view opens in the **secondary sidebar**; older versions use the Activity Bar.

## What you are looking at

The view is the GakrCLI CLI itself, running in a real PTY. Everything the CLI does in a terminal works here unchanged: the prompt, slash commands, provider selection, tool approvals, plan mode, and MCP servers. The extension does not re-implement any of it.

Because it is a real TTY, keyboard shortcuts behave as the CLI expects — arrow keys navigate menus, `Tab` completes, `Ctrl+C` interrupts, and full-screen redraws work.

## Toolbar

The view has four buttons above the terminal:

| Button | What it does |
|---|---|
| **New Conversation** | Starts a fresh CLI process, discarding the current conversation. Confirms first. Reads **Start** when no CLI is running. |
| **Copy** | Copies the current selection to the clipboard. |
| **Paste** | Pastes the clipboard into the CLI at the cursor. `Ctrl+V` / `Cmd+V` works too. |
| **Reconnect** | Reattaches to the running session and replays its output, for when the panel looks frozen or empty. |

## Keeping a session alive

The PTY is owned by the extension host, not the webview. Collapsing the sidebar, switching views, or reloading the webview leaves the CLI running. When the view comes back, the scrollback buffer is replayed so you see where you left off.

## Starting a new conversation

**New Conversation** terminates the current CLI process and starts a fresh one, after a confirmation prompt. Use it to start over, to clear a stuck session, or after changing the CLI executable. The same action is available as `GakrCLI: Restart Terminal Session` in the Command Palette.

When the CLI exits on its own — for example after `/exit` — the panel shows `Session ended (code N)` with a **Start a new conversation** button, and `Enter` starts a new conversation. Keystrokes are dropped at that point because there is no process left to receive them. The CLI prints a `gakrcli --resume <id>` hint on exit; copy it from the terminal to resume that session from a shell.

## Resizing

Resizing the panel or the sidebar re-fits the terminal and tells the CLI once, after you stop dragging, so it redraws a single time instead of once per pixel.

## Fonts and scrollback

The terminal follows your `editor.fontFamily` unless you override it:

| Setting | Default | Meaning |
|---|---|---|
| `gakrcli.terminalFontSize` | `12` | Terminal font size in pixels |
| `gakrcli.terminalFontFamily` | `""` | Font family; empty follows the editor |
| `gakrcli.terminalScrollback` | `10000` | Lines of scrollback retained |

Changes apply live, without restarting the session.

## Installing the CLI

The extension needs the `gakrcli` CLI on your `PATH`. If it is missing, activation shows a notification with the install command. The terminal view also detects this and offers the same command.

If you run the CLI from a source checkout or a custom path, point the extension at it:

```json
{
  "gakrcli.gakrcliProcessWrapper": "node /path/to/gakrcli/bin/gakrcli"
}
```

The setting accepts a full command, not just a path, so wrappers like `npx gakrcli` work too.
