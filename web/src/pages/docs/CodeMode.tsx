import DocsLayout from '../../components/DocsLayout'

const toc = [
  { id: 'what', label: 'what it is' },
  { id: 'enable', label: 'enabling it' },
  { id: 'repl', label: 'the REPL tool' },
  { id: 'sandbox', label: 'the sandbox' },
  { id: 'limits', label: 'limits & caps' },
  { id: 'compat', label: 'what is not available' },
]

const caps = [
  { key: 'concurrent tool calls', value: '8' },
  { key: 'total tool calls per script', value: '100' },
  { key: 'mutating calls (write/edit/notebook)', value: '50' },
  { key: 'shell calls (Bash/PowerShell)', value: '25' },
  { key: 'agent calls', value: '5' },
  { key: 'script timeout', value: '10 minutes' },
  { key: 'maximum script size', value: '100,000 characters' },
]

export default function CodeMode() {
  return (
    <DocsLayout
      title="gakrcli Code Mode — orchestrate tools with JavaScript"
      description="Experimental Code Mode collapses the file, shell, and agent tools into one REPL tool that runs JavaScript in an isolated QuickJS sandbox, so multi-step work costs less context."
      heading="code mode"
      lede="An experimental session mode where the model writes JavaScript that calls the tools, instead of calling each tool directly."
      toc={toc}
    >
      <p>
        In a normal session every tool call is a round trip: the model emits a tool
        call, the result comes back as a message, and both stay in the context
        window. Code Mode flips that. The file, shell, and agent tools become
        functions inside a sandbox, the model submits a single script, and only what
        the script returns reaches the conversation. Ten file edits in one turn cost
        one message instead of twenty.
      </p>

      <h2 id="what">what it is</h2>
      <ul>
        <li><strong>One tool instead of many.</strong> <code>REPL</code> replaces the direct <code>Read</code>, <code>Write</code>, <code>Edit</code>, <code>Glob</code>, <code>Grep</code>, <code>Bash</code>, <code>NotebookEdit</code>, <code>PowerShell</code>, and <code>Agent</code> tools. Those names still exist, but only as functions callable from inside a script.</li>
        <li><strong>Real tools underneath.</strong> A call inside the script is routed through the same permission pipeline as a direct call: the allow/deny rules, the sandbox decision, and the approval dialog all still apply. Code Mode changes the calling convention, not the permissions.</li>
        <li><strong>Ergonomic names.</strong> Inside the sandbox the primitives are installed under friendly names — <code>read</code>, <code>write</code>, <code>edit</code>, <code>glob</code>, <code>grep</code>, <code>bash</code>, <code>notebookEdit</code>, <code>powerShell</code>, <code>agent</code> — while the canonical tool identity stays the same.</li>
        <li><strong>MCP tools come along.</strong> Tools from connected MCP servers are callable too, so a script can mix local file work with an external service.</li>
      </ul>

      <h2 id="enable">enabling it</h2>
      <p>
        Code Mode is opt-in, experimental, and resolved once at startup. Set the
        environment variable before launching an interactive session:
      </p>
      <pre><code>{`# shell
GAKR_CODE_EXPERIMENTAL_CODE_MODE=1 gakrcli

# PowerShell
$env:GAKR_CODE_EXPERIMENTAL_CODE_MODE = "1"; gakrcli`}</code></pre>
      <p>
        It can also be set in the <code>env</code> block of your <em>user</em> settings.
        Project and local settings are deliberately ignored for this switch, so
        checking out a repository cannot silently turn your session into Code Mode.
        An explicit falsy value (<code>0</code>, <code>false</code>, <code>no</code>)
        wins over a truthy one in the other source.
      </p>
      <p>
        Only interactive CLI sessions activate it — <code>--print</code>, the SDK, and
        other programmatic entrypoints always run with direct tools. The first time
        it activates you get a consent notice; the session is then marked as a Code
        Mode session.
      </p>
      <p>
        <strong>Resuming matters:</strong> a session created in Code Mode can only be
        resumed while the flag is set. Without it, <code>--resume</code> refuses the
        session and tells you to enable the variable first, because replaying a
        transcript whose tool calls were script-shaped against a direct-tool agent
        would lose information.
      </p>

      <h2 id="repl">the REPL tool</h2>
      <p>
        The tool takes exactly one parameter: <code>code</code>, a string of
        JavaScript. The script runs in the foreground, and its return value is what
        the model sees:
      </p>
      <pre><code>{`// one script, many tool calls
const found = await glob({ pattern: 'src/**/*.ts' })
let rewritten = 0

for (const filePath of found.filenames) {
  const result = await read({ file_path: filePath })
  if (result.type !== 'text') continue                 // skip binaries/images
  if (!result.file.content.includes('TODO(')) continue

  await edit({
    file_path: filePath,
    old_string: 'TODO(',
    new_string: 'NOTE(',
    replace_all: true,
  })
  rewritten++
}

const tests = await bash({ command: 'bun run test' })
return { rewritten, testTail: tests.stdout.slice(-2000) }`}</code></pre>
      <p>
        Each call returns that tool&rsquo;s normal output object, so a script reads{' '}
        <code>result.file.content</code> from <code>read</code>,{' '}
        <code>found.filenames</code> from <code>glob</code>, and{' '}
        <code>tests.stdout</code> from <code>bash</code> &mdash; the same shapes the
        model sees in a direct-tool session.
      </p>
      <p>
        The REPL result object reports <code>status</code> (<code>completed</code>,{' '}
        <code>error</code>, <code>timeout</code>, or <code>aborted</code>), the
        returned <code>result</code>, captured <code>stdout</code> and{' '}
        <code>stderr</code>, <code>durationMs</code>, and the list of{' '}
        <code>toolsUsed</code>. Large returns are persisted to disk and the model gets
        a preview plus a path, rather than the whole payload in context.
      </p>

      <h2 id="sandbox">the sandbox</h2>
      <p>
        Scripts execute in a QuickJS runtime — not Node, not the host process. There
        is no <code>require</code>, no filesystem access, no network access, and no
        <code>process</code> object inside the guest: the only way out is through the
        tool functions, and each of those goes through the normal permission check.
        The runtime is what makes it safe to let the model write loops and
        conditionals over tool calls.
      </p>

      <h2 id="limits">limits &amp; caps</h2>
      <p>Every script runs under a resource budget so a runaway loop cannot pin the session:</p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">limit</th>
              <th scope="col">value</th>
            </tr>
          </thead>
          <tbody>
            {caps.map(c => (
              <tr key={c.key}>
                <td>{c.key}</td>
                <td><code>{c.value}</code></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2 id="compat">what is not available inside a script</h2>
      <p>
        Some tools stay outside the sandbox because they control the session itself:
        <code>REPL</code>, <code>Skill</code>, <code>TodoWrite</code>, the v2 task
        tools (<code>TaskCreate</code>, <code>TaskGet</code>, <code>TaskUpdate</code>,{' '}
        <code>TaskList</code>, <code>TaskOutput</code>, <code>TaskStop</code>), the
        plan-mode tools, the worktree tools, and <code>AskUserQuestion</code>. Those
        keep their normal, direct behavior.
      </p>
      <p>
        Scripts are also foreground-only: calling <code>Bash</code> with{' '}
        <code>run_in_background</code>, or spawning an <code>Agent</code> with a
        team/name/model override, is rejected inside a script. Long-running work
        belongs in a normal tool call or a delegated background agent.
      </p>
      <p>
        If you would rather stay on direct tools, do nothing — Code Mode is off by
        default, and leaving the variable unset is the supported way to opt out.
      </p>
    </DocsLayout>
  )
}
