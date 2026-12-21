import DocsLayout from '../../components/DocsLayout'

const toc = [
  { id: 'what', label: 'what it is' },
  { id: 'platforms', label: 'platforms' },
  { id: 'quickstart', label: 'quick start' },
  { id: 'platform-setup', label: 'platform setup' },
  { id: 'cli', label: 'CLI and /gateway' },
  { id: 'chat-commands', label: 'chat commands' },
  { id: 'access', label: 'access and pairing' },
  { id: 'sessions', label: 'sessions and busy modes' },
  { id: 'approvals', label: 'approvals' },
  { id: 'state', label: 'state layout' },
  { id: 'limits', label: 'limits' },
]

const platforms = [
  {
    name: 'Telegram',
    transport: 'Bot API long polling (getUpdates)',
    chat: 'Private text chats only; groups, media, and files are ignored.',
    token: 'Bot token from BotFather (123456:ABC...)',
  },
  {
    name: 'Discord',
    transport: 'Gateway WebSocket v10 with REST replies',
    chat: 'Direct messages only; guild channel messages are ignored. No privileged Message Content intent is required.',
    token: 'Bot token from the Discord Developer Portal (MTIz...)',
  },
  {
    name: 'Slack',
    transport: 'Socket Mode through Bolt',
    chat: 'Direct messages and app mentions in channels.',
    token: 'Bot token (xoxb-...) plus an app-level token (xapp-...) for Socket Mode',
  },
  {
    name: 'WhatsApp',
    transport: 'Not implemented yet',
    chat: 'Listed as under development; configure is not available.',
    token: '—',
  },
]

const userCommands = [
  { cmd: '/start', desc: 'Welcome message and your role.' },
  { cmd: '/help', desc: 'List user commands, plus owner commands for owners. Alias: /commands.' },
  { cmd: '/ping', desc: 'Check that the bot is responsive.' },
  { cmd: '/whoami', desc: 'Show your user id, chat id, platform, and role.' },
  { cmd: '/status', desc: 'Show this chat session, model, effort, mode, busy state, queue, and working directory.' },
  { cmd: '/new', desc: 'Start a new session for this chat. Aliases: /clear, /reset.' },
  { cmd: '/stop', desc: 'Stop the current agent turn.' },
  { cmd: '/sessions', desc: 'List your sessions for this chat.' },
  { cmd: '/resume <number|session-id>', desc: 'Resume one of your saved sessions.' },
  { cmd: '/model [model-name|default]', desc: 'Show or set the model for this chat.' },
  { cmd: '/effort [low|medium|high|max|xhigh|auto]', desc: 'Show or set reasoning effort for this chat.' },
  { cmd: '/mode [interactive|acceptEdits|plan]', desc: 'Show or set the permission mode for this chat.' },
  { cmd: '/busy [steer|queue|interrupt]', desc: 'Show or set what happens to messages sent during an active turn.' },
  { cmd: '/queue [<prompt>|list|clear]', desc: 'Queue a prompt, or list or clear queued prompts. Alias: /q.' },
  { cmd: '/steer <prompt>', desc: 'Add guidance to the active turn without cancelling running tools. Aliases: /s, /inject.' },
  { cmd: '/approvals [auto on|off|clear]', desc: 'Show or change auto-approve and always-allowed tools for this chat.' },
  { cmd: '/approve [once|always|<pairing-code>]', desc: 'Approve a pending tool request. Owners can also approve a pairing code.' },
  { cmd: '/deny [<pairing-code>]', desc: 'Deny a pending tool request. Owners can also deny a pairing code.' },
  { cmd: '/version', desc: 'Show the GakrCLI version.' },
]

const ownerCommands = [
  { cmd: '/providers', desc: 'List provider profiles and the active one.' },
  { cmd: '/provider [use <id|name>]', desc: 'Show or switch the active provider profile.' },
  { cmd: '/mcp [enable|disable <name>]', desc: 'List, enable, or disable MCP servers.' },
  { cmd: '/plugin [enable|disable <plugin>]', desc: 'List, enable, or disable plugins. Alias: /plugins.' },
  { cmd: '/skills', desc: 'List available skills and prompt commands.' },
  { cmd: '/config', desc: 'Show the gateway configuration summary.' },
  { cmd: '/owners [list|add <id>|remove <id>]', desc: 'List, add, or remove gateway owners.' },
  { cmd: '/pending', desc: 'List pending pairing requests.' },
]

export default function MessagingGateway() {
  return (
    <DocsLayout
      title="gakrcli messaging gateway — Telegram, Discord, and Slack bot"
      description="Connect GakrCLI to Telegram, Discord, or Slack with gakrcli gateway. Configure a bot token, run the background worker, pair users, manage sessions, approvals, and busy modes from chat."
      heading="messaging gateway"
      lede="Run GakrCLI as a chat bot on Telegram, Discord, or Slack. Each chat keeps its own session, and the bot uses the same agent loop and tools as the CLI."
      toc={toc}
    >
      <h2 id="what">what it is</h2>
      <p>
        <code>gakrcli gateway</code> connects a messaging platform to the same agent backend as the
        terminal. A small background worker receives messages, runs the agent per chat, sends the
        reply, and keeps per-chat sessions and settings on disk. The gateway is enabled in the bundled
        CLI and does not need any environment variables.
      </p>
      <ul>
        <li><strong>Per-chat sessions.</strong> Every chat keeps its own session, model, effort, permission mode, and working directory.</li>
        <li><strong>Owner and allowed-user access.</strong> Unknown users are held behind a pairing code until an owner approves them.</li>
        <li><strong>Chat approvals.</strong> Tool requests can be answered with <code>/approve</code> and <code>/deny</code>, or auto-approved per chat.</li>
        <li><strong>Busy modes.</strong> Send a message during a running turn and choose to steer, queue, or interrupt it.</li>
        <li><strong>Shared commands.</strong> Prompt slash commands and skills, such as <code>/review</code>, work in chat like they do in the CLI.</li>
      </ul>

      <h2 id="platforms">platforms</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">platform</th>
              <th scope="col">transport</th>
              <th scope="col">chat support</th>
              <th scope="col">token</th>
            </tr>
          </thead>
          <tbody>
            {platforms.map(p => (
              <tr key={p.name}>
                <td><strong>{p.name}</strong></td>
                <td>{p.transport}</td>
                <td>{p.chat}</td>
                <td>{p.token}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="quickstart">quick start</h2>
      <pre><code>{`# interactive setup (inside a session)
/gateway configure

# or from a shell
gakrcli gateway configure

# start the background worker
gakrcli gateway start

# check status
gakrcli gateway status`}</code></pre>
      <p>
        The configure flow asks for the platform, bot token, Slack app-level token when Slack is
        selected, owner user IDs, working directory, permission mode (<code>interactive</code>,{' '}
        <code>acceptEdits</code>, or <code>plan</code>), and auto-approve default. It validates the
        token with the platform API and asks before saving a rejected token.
      </p>
      <p>
        If no owner ID is set, message the bot once. It replies with your user ID and pairing code.
        Run configure again and enter the user ID as an owner, then approve the pairing request with{' '}
        <code>/approve &lt;code&gt;</code>.
      </p>

      <h2 id="platform-setup">platform setup</h2>
      <h3>Telegram</h3>
      <ol>
        <li>Open Telegram, talk to <strong>BotFather</strong>, run <code>/newbot</code>, and copy the bot token.</li>
        <li>Run <code>gakrcli gateway configure</code>, select Telegram, and paste the bot token.</li>
        <li>Add your Telegram user ID as an owner, then start the gateway.</li>
        <li>Open a private chat with the bot and send a message or <code>/help</code>.</li>
      </ol>
      <p>
        Telegram uses Bot API long polling (<code>getUpdates</code>), so no public webhook URL is
        needed. Only private text chats are handled.
      </p>

      <h3>Discord</h3>
      <ol>
        <li>Open the Discord Developer Portal, create an application, and open the Bot tab.</li>
        <li>Create or reset the bot token and copy it.</li>
        <li>Invite the bot to a server you share with it so direct messages are allowed.</li>
        <li>Run <code>gakrcli gateway configure</code>, select Discord, and paste the bot token.</li>
        <li>Add your Discord user ID as an owner, start the gateway, and DM the bot.</li>
      </ol>
      <p>
        The Discord adapter connects to Gateway v10 and handles direct messages only. Guild channel
        messages are ignored, and no privileged Message Content intent is needed.
      </p>

      <h3>Slack</h3>
      <ol>
        <li>Create a Slack app at <code>api.slack.com/apps</code>.</li>
        <li>Enable <strong>Socket Mode</strong> and create an app-level token with the <code>connections:write</code> scope (<code>xapp-...</code>).</li>
        <li>Add bot token scopes for posting messages, reading messages and DMs, and opening DMs (for example <code>chat:write</code>, <code>im:history</code>, <code>im:read</code>, <code>im:write</code>, and <code>app_mentions:read</code>).</li>
        <li>Subscribe to the <code>message.im</code> and <code>app_mention</code> bot events, then install the app to your workspace.</li>
        <li>Copy the bot token (<code>xoxb-...</code>) and the app-level token, then run <code>gakrcli gateway configure</code>, select Slack, and paste both tokens.</li>
      </ol>
      <p>
        Slack runs over Socket Mode, so no public request URL is required. The bot replies to direct
        messages and app mentions. Long replies are split below Slack's message size limit.
      </p>

      <h2 id="cli">CLI and /gateway</h2>
      <p>Both the shell command and the in-session slash command use the same subcommands:</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">command</th>
              <th scope="col">what it does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>gakrcli gateway status</code> / <code>/gateway status</code></td>
              <td>Show worker state, configured platforms, and the log path. This is the default subcommand.</td>
            </tr>
            <tr>
              <td><code>gakrcli gateway configure</code> / <code>/gateway configure</code></td>
              <td>Open the interactive platform configuration flow.</td>
            </tr>
            <tr>
              <td><code>gakrcli gateway start [platform]</code> / <code>/gateway start [platform]</code></td>
              <td>Start the background worker for all enabled platforms, or one platform.</td>
            </tr>
            <tr>
              <td><code>gakrcli gateway stop</code> / <code>/gateway stop</code></td>
              <td>Stop the background worker (SIGTERM, then SIGKILL if needed).</td>
            </tr>
            <tr>
              <td><code>gakrcli gateway help</code></td>
              <td>Show subcommands, platform list, and state directory.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Worker logs go to <code>~/.gakrcli/gateway/gateway.log</code>.
      </p>

      <h2 id="chat-commands">chat commands</h2>
      <p>
        Send any plain text to talk to the agent. Send a slash command to manage the chat. Commands
        marked owner-only reply with <code>This command is owner-only.</code> for other users.
      </p>
      <h3>user commands</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">command</th>
              <th scope="col">what it does</th>
            </tr>
          </thead>
          <tbody>
            {userCommands.map(c => (
              <tr key={c.cmd}>
                <td><code>{c.cmd}</code></td>
                <td>{c.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h3>owner commands</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">command</th>
              <th scope="col">what it does</th>
            </tr>
          </thead>
          <tbody>
            {ownerCommands.map(c => (
              <tr key={c.cmd}>
                <td><code>{c.cmd}</code></td>
                <td>{c.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Prompt commands and skills from the CLI, such as <code>/review</code>, expand and run as a
        prompt. Send <code>/help</code> in chat to see what is available on that platform.
      </p>

      <h2 id="access">access and pairing</h2>
      <p>Users fall into three roles: owner, allowed, and unknown. Unknown users cannot run the bot.</p>
      <ol>
        <li>An unknown user sends a message. The bot creates a pairing code and replies with the user ID and code.</li>
        <li>The bot sends the user details and code to every configured owner as a direct message.</li>
        <li>An owner replies <code>/approve &lt;code&gt;</code> or <code>/deny &lt;code&gt;</code>.</li>
        <li>On approval the user is added to the allowed list and gets a notice.</li>
      </ol>
      <p>
        If no owner is configured, the request is stored and the user is told that the owner must run{' '}
        <code>gakrcli gateway configure</code>. Owners can also manage the list with{' '}
        <code>/owners add &lt;id&gt;</code>, <code>/owners remove &lt;id&gt;</code>, and{' '}
        <code>/pending</code>.
      </p>

      <h2 id="sessions">sessions and busy modes</h2>
      <p>
        A chat keeps the same session across turns, worker restarts, and idle periods. Use{' '}
        <code>/new</code> to start a fresh session, <code>/sessions</code> to list saved sessions, and{' '}
        <code>/resume</code> to switch back. Different chats run concurrently.
      </p>
      <p>
        Each chat runs one turn at a time. A new message during an active turn follows the chat's busy
        mode:
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">busy mode</th>
              <th scope="col">behavior</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>steer</code> (default)</td>
              <td>Injects the prompt into the active turn at its next model step without cancelling running tools. If the turn ends first, it runs as the next turn.</td>
            </tr>
            <tr>
              <td><code>queue</code></td>
              <td>Keeps the prompt in a per-chat queue and runs it after the active turn finishes.</td>
            </tr>
            <tr>
              <td><code>interrupt</code></td>
              <td>Cancels the active turn, drops queued prompts, and runs the new message.</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2 id="approvals">approvals</h2>
      <ul>
        <li><strong>Interactive mode</strong> asks in chat for each tool request. Reply <code>/approve</code>, <code>/approve always</code>, or <code>/deny</code>.</li>
        <li><strong>Always allow</strong> adds that tool to the chat's always-allowed list for later requests.</li>
        <li><strong>Auto-approve</strong> can be set as the platform default during configure, or turned on or off per chat with <code>/approvals auto on|off</code>.</li>
        <li><strong>Clear</strong> removes the chat's always-allowed tools with <code>/approvals clear</code>.</li>
        <li>A tool request times out after 5 minutes and is treated as denied.</li>
      </ul>

      <h2 id="state">state layout</h2>
      <pre><code>{`~/.gakrcli/gateway/
  gateway.json                 worker pid and platforms
  gateway.log                  worker logs
  <platform>/
    config.json                token, cwd, permission mode, auto-approve
    access.json                owners, allowed users, pending pairing requests
    sessions.json              per-chat active session, history, preferences
    approvals.json             per-chat auto-approve and always-allowed tools`}</code></pre>
      <p>
        State files are written with mode <code>0600</code> where the OS supports it. The gateway
        stores state under <code>~/.gakrcli/gateway/</code>; it does not use{' '}
        <code>~/.gakrcli/channels/</code>.
      </p>

      <h2 id="limits">limits</h2>
      <ul>
        <li><strong>Telegram</strong> — private text chats only. The bot ignores groups, media, uploads, and outbound file attachments. Long replies are split below the Telegram message limit and formatted from markdown to Telegram HTML.</li>
        <li><strong>Discord</strong> — direct messages only. Guild messages are ignored. Replies disable mention parsing so agent output cannot ping <code>@everyone</code> or roles.</li>
        <li><strong>Slack</strong> — Socket Mode only. The bot handles direct messages and app mentions, and splits long replies below the Slack limit.</li>
        <li><strong>WhatsApp</strong> — listed in the platform picker as under development and cannot be configured yet.</li>
      </ul>
      <p>
        For provider setup and local testing, see the <a href="/docs/providers/">providers page</a> and the{' '}
        <a href="/docs/slash-commands/">slash commands</a> page.
      </p>
    </DocsLayout>
  )
}
