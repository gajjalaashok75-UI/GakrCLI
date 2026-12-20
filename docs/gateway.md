# Messaging gateway

`gakrcli gateway` connects a messaging platform (Telegram first) to the same
agent backend as the CLI runtime loop. It uses the in-process SDK
`query()`, which wraps the same `QueryEngine` loop as the REPL.

## Commands

```bash
gakrcli gateway [status|start|stop|configure]
```

- `configure` is interactive. It asks for the platform, bot token, owner user
  IDs, working directory, permission mode, and auto-approve default.
- `start` spawns a detached worker. Logs go to `~/.gakrcli/gateway/gateway.log`.
- `stop` sends SIGTERM, then SIGKILL if needed.
- `status` shows the worker state and configured platforms.

Inside the REPL, `/gateway` does the same thing. `/gateway configure` renders
the interactive form.

## State layout

```
~/.gakrcli/gateway/
  gateway.json                 worker pid and platforms
  gateway.log                  worker logs
  <platform>/
    config.json                token, cwd, permission mode, auto-approve
    access.json                owners, allowed users, pending pairing requests
    sessions.json              per-chat active session, session history, preferences
    approvals.json             per-chat auto-approve and always-allowed tools
```

Files are written with mode `0600` where the OS supports it. The gateway does
not use `~/.gakrcli/channels/`.

## Unknown users and pairing

Unknown users are not allowed to use the bot. When an unknown user sends a
message:

1. The bot creates a pairing code and replies with the user ID and the code.
2. The bot messages every configured owner with the user details and the code.
3. The owner replies `/approve <code>` or `/deny <code>` in chat.
4. On approval the user is added to the allowed list and gets a notice.

If no owner is configured, the bot stores the request and tells the user that
the owner must run `gakrcli gateway configure`.

## Chat commands

Commands are split into user commands and owner commands. Non-owners get
`This command is owner-only.` for owner commands.

User commands: `/start`, `/help`, `/ping`, `/whoami`, `/status`, `/new`,
`/stop`, `/sessions`, `/resume`, `/model`, `/effort`, `/mode`, `/busy`,
`/queue`, `/steer`, `/approvals`, `/approve`, `/deny`, `/version`.

Owner commands: `/providers`, `/provider use <id|name>`, `/mcp`,
`/plugins`, `/skills`, `/config`, `/owners`, `/pending`.

Skills and prompt commands (for example `/review`) expand through the normal
command definitions and are sent to the agent as prompts.

## Busy chats and steering

Each chat runs one turn at a time. A new prompt in the same chat follows the
chat's busy mode (default `steer`):

- `steer` - inject the prompt into the active turn at its next model step
  without cancelling running tools. If the turn ends before the prompt is
  consumed, the gateway runs it as the next turn.
- `queue` - keep the prompt in a per-chat FIFO queue and run it after the
  active turn finishes.
- `interrupt` - cancel the active turn, drop old queued prompts, and run the
  new prompt.

Use `/busy [steer|queue|interrupt]`, `/queue [list|clear|<prompt>]`, and
`/steer <prompt>`. Different chats run concurrently. Per-chat queues are
serialized. Steering entries are scoped to the chat session, so chats cannot
inject prompts into each other.

## Sessions

A chat keeps the same session across turns, worker restarts, and long idle
periods. The session id lives in `sessions.json`, and SDK transcript loading
restores the conversation on the next message.

- `/new` starts a fresh session and keeps the old one in history.
- `/sessions` lists the current session and saved history for this chat.
- `/resume <number|session-id>` switches back to a saved session.
- `/stop` aborts the active turn but keeps the session for the next message.

## Approvals

- `default` permission mode asks in chat for each tool request.
- `/approve` allows one request, `/approve always` allows that tool for the
  current chat immediately (including later requests in the same turn), and
  `/deny` rejects it.
- `/approvals auto on` bypasses per-tool prompts for the current chat.
- The permission timeout is 5 minutes; a timed-out request is denied.

## Telegram transport limits (v1)

- Long polling uses `getUpdates` with a 25 second poll timeout and exponential
  backoff on errors. Inbound updates are dispatched per chat without blocking
  the poll loop, so one slow handler does not stop other chats.
- Outbound text is split below Telegram's 4096 character limit.
- Private text chats only. The bot ignores groups, edited messages, media,
  uploads, and outbound file attachments in this version.

## Extending platforms

Add an adapter that implements `PlatformAdapter`
(`src/services/gateway/adapters/types.ts`) and register it in
`src/services/gateway/adapters/index.ts`. Config, access, sessions, and the
command layer are platform-independent.
