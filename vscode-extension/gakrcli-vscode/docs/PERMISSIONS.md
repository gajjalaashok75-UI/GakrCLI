# Permissions

GakrCLI's permission system belongs to the CLI, not the extension.

The extension renders the CLI's terminal output verbatim, so permission prompts — allow once, allow always, deny, and plan-mode approvals — appear exactly as the CLI draws them and are answered with normal keystrokes.

## Why the extension does not intercept permissions

An earlier design proxied tool approvals through a chat UI. That required the extension to understand every permission decision the CLI could make, and it silently broke whenever the CLI added or changed a mode.

By running the CLI in a real PTY, approvals stay authoritative in one place. The extension has no code path that can approve or deny a tool call.

## Configuring rules

Rules are configured where the CLI reads them — its own settings files and `/permissions` command. See the [GakrCLI CLI documentation](https://github.com/gajjalaashok75-UI/gakrcli) for the rule format.

The extension ships a JSON schema for editor validation of `.gakrcli/settings.json` and `.gakrcli/settings.local.json`.
