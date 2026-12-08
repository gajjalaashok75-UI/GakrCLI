import DocsLayout from '../../components/DocsLayout'

const toc = [
  { id: 'what', label: 'what it is' },
  { id: 'install', label: 'installation' },
  { id: 'usage', label: 'using it' },
  { id: 'settings', label: 'settings' },
  { id: 'commands', label: 'commands & keys' },
  { id: 'cli-required', label: 'the CLI is required' },
]

const settings = [
  {
    key: 'gakrcli.gakrcliProcessWrapper',
    value: '—',
    description: 'Executable path used to launch the GakrCLI process. Set it when the CLI is not on PATH.',
  },
  {
    key: 'gakrcli.terminalHeapSizeMb',
    value: '8192',
    description: 'Heap size (MB) passed to the CLI process in the terminal view.',
  },
  {
    key: 'gakrcli.terminalFontSize',
    value: '12',
    description: 'Font size (px) for the terminal view, from 6 to 40.',
  },
  {
    key: 'gakrcli.terminalFontFamily',
    value: '(empty)',
    description: 'Font family for the terminal view. Empty follows editor.fontFamily.',
  },
  {
    key: 'gakrcli.terminalScrollback',
    value: '10000',
    description: 'Scrollback lines retained by the terminal view.',
  },
]

const commands = [
  { command: 'GakrCLI: Focus Terminal', key: '—', description: 'Show and focus the sidebar terminal.' },
  { command: 'GakrCLI: Focus Terminal (Keyboard)', key: 'Cmd+Esc', description: 'Focus the terminal from the keyboard (Ctrl+Esc where Cmd is not available).' },
  { command: 'GakrCLI: Restart Terminal Session', key: '—', description: 'Kill the current CLI process and start a fresh one.' },
  { command: 'GakrCLI: Show Logs', key: '—', description: 'Open the extension output channel for troubleshooting.' },
]

export default function VSCodeExtension() {
  return (
    <DocsLayout
      title="gakrcli VS Code extension — the CLI in your sidebar"
      description="Install and configure the GakrCLI VS Code extension: a real PTY running the CLI TUI in your sidebar, with live settings, toolbar actions, and IDE diagnostics for the agent."
      heading="vs code extension"
      lede="The same CLI you run in a shell, given a terminal inside VS Code — not a reimplementation of the chat UI."
      toc={toc}
    >
      <h2 id="what">what it is</h2>
      <p>
        The extension hosts the GakrCLI CLI in a real PTY inside the editor and renders
        that terminal in the sidebar. Everything the CLI does — provider routing, tools,
        slash commands, MCP, permissions, Code Mode — works unchanged, because it is the
        same binary. There is nothing to keep in sync: a CLI update changes the extension
        automatically.
      </p>
      <ul>
        <li><strong>Real terminal.</strong> Arrow-key menus, Tab completion, Ctrl+C interrupts, and full-screen redraws behave as they do in a shell.</li>
        <li><strong>Session survives view changes.</strong> Collapsing the sidebar or switching views never disturbs the running session.</li>
        <li><strong>Toolbar actions.</strong> New conversation, copy, paste, and reconnect without remembering CLI keys.</li>
        <li><strong>Editor-matching fonts and live settings.</strong> Font size and scrollback changes apply without restarting.</li>
        <li><strong>IDE tools for the CLI.</strong> The extension serves diagnostics and code execution over localhost, which the CLI discovers automatically.</li>
      </ul>

      <h2 id="install">installation</h2>
      <p>The extension requires VS Code 1.94 or later and the CLI installed separately.</p>
      <pre><code>{`# the CLI the extension hosts
npm install -g @gakr-gakr/gakrcli@latest

# the extension
code --install-extension gakr-gakr.gakrcli-vscode`}</code></pre>
      <p>
        You can also install it from the Extensions view by searching for
        <strong> GakrCLI</strong>, or from a <code>.vsix</code> build with{' '}
        <code>code --install-extension gakrcli-vscode-1.5.0.vsix</code>.
      </p>

      <h2 id="usage">using it</h2>
      <p>
        Open the GakrCLI view in the activity bar. The first launch starts a session in
        your workspace folder. If the CLI cannot be found, the extension offers a
        one-click install prompt; point it at a specific binary with{' '}
        <code>gakrcli.gakrcliProcessWrapper</code> if you use a version manager or a
        global install outside PATH.
      </p>
      <p>
        When the CLI exits (<code>/exit</code>), the panel says so and Enter starts a new
        conversation. <strong>Restart Terminal Session</strong> is the escape hatch when
        a process is wedged.
      </p>

      <h2 id="settings">settings</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">setting</th>
              <th scope="col">default</th>
              <th scope="col">what it does</th>
            </tr>
          </thead>
          <tbody>
            {settings.map(s => (
              <tr key={s.key}>
                <td><code>{s.key}</code></td>
                <td><code>{s.value}</code></td>
                <td>{s.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="commands">commands &amp; keys</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">command</th>
              <th scope="col">default key</th>
              <th scope="col">what it does</th>
            </tr>
          </thead>
          <tbody>
            {commands.map(c => (
              <tr key={c.command}>
                <td>{c.command}</td>
                <td><code>{c.key}</code></td>
                <td>{c.description}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="cli-required">the CLI is required</h2>
      <p>
        The extension has no model logic of its own. Provider setup lives in the CLI:
        run <code>/provider</code> inside the terminal, or set environment variables
        before launching. See the <a href="/docs/providers/">providers page</a> for the
        full list, and the <a href="/docs/slash-commands/">slash commands</a> page for
        everything you can type into it.
      </p>
      <p>
        Development setup, architecture, and publishing notes live in the extension&rsquo;s
        own docs directory: <code>vscode-extension/gakrcli-vscode/docs/</code>.
      </p>
    </DocsLayout>
  )
}
