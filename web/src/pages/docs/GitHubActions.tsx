import DocsLayout from '../../components/DocsLayout'
import { AUTO_WORKFLOW, MENTION_WORKFLOW } from '../../data/githubActionsWorkflows'

const toc = [
  { id: 'what', label: 'what it is' },
  { id: 'quickstart', label: 'quick start' },
  { id: 'secrets', label: 'secrets and provider' },
  { id: 'workflows', label: 'workflow files' },
  { id: 'events', label: 'events and behavior' },
  { id: 'status', label: 'status and time limits' },
  { id: 'security', label: 'security and branches' },
  { id: 'prompts', label: 'example prompts' },
  { id: 'troubleshooting', label: 'troubleshooting' },
]

export default function GitHubActions() {
  return (
    <DocsLayout
      title="gakrcli GitHub Actions — review PRs, fix issues, and reply to @gakrcli"
      description="Set up GakrCLI GitHub Actions with /install-github-app. New pull requests are reviewed, new issues are fixed with a pull request, pushes to main are checked, and @gakrcli mentions start a run. Includes workflow files, secrets, repository variables, and status heartbeats."
      heading="github actions"
      lede="Run GakrCLI inside GitHub Actions. It reviews new pull requests, fixes new issues, checks pushes to main, and answers @gakrcli requests in issues and PR comments."
      toc={toc}
    >
      <h2 id="what">what it is</h2>
      <p>
        GitHub Actions integration installs the published CLI with npm and runs it headless with{' '}
        <code>gakrcli -p</code>. No external GitHub App or action repository is needed. GakrCLI gets the
        event payload, the repository, and the pull request diff. It can commit to a branch and open or
        update a pull request with <code>gh</code>.
      </p>
      <ul>
        <li><strong>New pull request</strong> — reviews the diff, posts the review as a PR comment, and pushes a fix when it finds a clear bug.</li>
        <li><strong>New issue</strong> — reads the issue, makes the fix, and opens a pull request.</li>
        <li><strong>Push to main</strong> — reviews the latest commits, runs checks, and reports problems.</li>
        <li><strong>@gakrcli mention</strong> — runs when an owner, member, or collaborator mentions <code>@gakrcli</code> in an issue or pull request comment.</li>
      </ul>
      <p>
        The workflows match the files created by the <code>/install-github-app</code> slash command in GakrCLI.
      </p>

      <h2 id="quickstart">quick start</h2>
      <ol>
        <li>Log in to the GitHub CLI with the <code>repo</code> and <code>workflow</code> scopes.</li>
        <li>Open your repository folder and start GakrCLI.</li>
        <li>Run <code>/install-github-app</code>.</li>
        <li>Select the repository, select the workflows, and enter your API key.</li>
        <li>Review the generated pull request and merge it into the default branch.</li>
      </ol>
      <pre><code>{`gh auth login
gh auth refresh -h github.com -s repo,workflow
gakrcli
/install-github-app`}</code></pre>
      <p>
        The command creates a branch, writes the workflow files, sets the secret, and opens a compare page
        to create the pull request. The workflows do not run on push or comment events until the pull
        request is merged into the default branch.
      </p>
      <p>
        In the repository settings, turn on <strong>Settings → Actions → General → Workflow permissions
        → Allow GitHub Actions to create and approve pull requests</strong>. The workflows already ask for
        write permissions, but this repository setting must also allow pull requests.
      </p>

      <h2 id="secrets">secrets and provider</h2>
      <p>
        The wizard stores your key as the <code>OPENAI_API_KEY</code> repository secret. The workflows use
        an OpenAI-compatible provider route with <code>GAKR_CODE_USE_OPENAI=1</code>.
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">name</th>
              <th scope="col">type</th>
              <th scope="col">purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>OPENAI_API_KEY</code></td>
              <td>secret</td>
              <td>Your provider key. The wizard sets this secret.</td>
            </tr>
            <tr>
              <td><code>GAKRCLI_BASE_URL</code></td>
              <td>variable</td>
              <td>Optional custom endpoint for your OpenAI-compatible provider.</td>
            </tr>
            <tr>
              <td><code>GAKRCLI_MODEL</code></td>
              <td>variable</td>
              <td>Optional model id for your OpenAI-compatible provider.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The wizard copies your local endpoint and model into the workflow when they are configured locally.
        If they are not copied, set the repository variables:
      </p>
      <pre><code>{`gh variable set GAKRCLI_BASE_URL --body "https://api.openai.com/v1"
gh variable set GAKRCLI_MODEL --body "gpt-4o"`}</code></pre>
      <p>
        GitHub provides <code>GITHUB_TOKEN</code> automatically. The workflow uses it as <code>GH_TOKEN</code>
        for git pushes and <code>gh</code> commands. Do not create a separate GitHub token for
        same-repository runs.
      </p>

      <h2 id="workflows">workflow files</h2>
      <h3>.github/workflows/gakrcli.yml — @gakrcli mentions</h3>
      <p>Runs when <code>@gakrcli</code> appears in an issue or pull request comment, review, or review comment.</p>
      <pre><code>{MENTION_WORKFLOW}</code></pre>
      <h3>.github/workflows/gakrcli-code-review.yml — automatic runs</h3>
      <p>Runs on new pull requests, new issues, and pushes to <code>main</code>. Fork pull requests are skipped because they do not receive repository secrets.</p>
      <pre><code>{AUTO_WORKFLOW}</code></pre>

      <h2 id="events">events and behavior</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">event</th>
              <th scope="col">workflow</th>
              <th scope="col">what happens</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>New pull request (<code>opened</code>, <code>synchronize</code>, <code>ready_for_review</code>, <code>reopened</code>)</td>
              <td>GakrCLI Auto</td>
              <td>Checks out the PR branch, reviews the diff, posts the review as a PR comment, and can push a fix.</td>
            </tr>
            <tr>
              <td>New issue (<code>opened</code>)</td>
              <td>GakrCLI Auto</td>
              <td>Reads the issue, fixes it on a new branch, and opens a pull request.</td>
            </tr>
            <tr>
              <td>Push to <code>main</code></td>
              <td>GakrCLI Auto</td>
              <td>Reviews the latest commits, runs checks, and reports problems. Change the branch list if your default branch is not <code>main</code>.</td>
            </tr>
            <tr>
              <td><code>@gakrcli</code> in a comment or review</td>
              <td>GakrCLI</td>
              <td>Runs the request, checks out the PR branch when needed, commits to a new branch, and opens a pull request or posts the response as a comment. The author must be OWNER, MEMBER, or COLLABORATOR.</td>
            </tr>
            <tr>
              <td>Issue or PR title/body contains <code>@gakrcli</code></td>
              <td>GakrCLI</td>
              <td>Runs the mention workflow on the <code>issues</code> event.</td>
            </tr>
            <tr>
              <td>Pull request from a fork</td>
              <td>GakrCLI Auto</td>
              <td>Skipped. Fork pull requests do not receive repository secrets.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The workflow captures the final <code>gakrcli</code> output and posts it as a comment on the pull
        request or issue, so the review is visible on GitHub, not only in the Actions log. Push events have
        no pull request or issue to comment on, so their output stays in the Actions log.
      </p>
              <p>
        Pushes made with <code>GITHUB_TOKEN</code> do not start new workflow runs, so a fix push does not
        create a loop.
      </p>
      <p>
        Branches created by GakrCLI are named <code>gakrcli/update-&lt;run id&gt;</code>. Turn on
        <strong>Settings → General → Automatically delete head branches</strong> in the repository so these
        branches are removed after their pull request is merged.
      </p>

      <h2 id="security">security and branches</h2>
      <ul>
        <li><strong>Branch naming</strong> — GakrCLI creates branches named <code>gakrcli/update-&lt;run id&gt;</code>. Turn on <strong>Settings → General → Automatically delete head branches</strong> so they are removed after their pull request is merged.</li>
        <li><strong>No run loop</strong> — pushes made with <code>GITHUB_TOKEN</code> do not start new workflow runs. When GakrCLI pushes a fix to a pull request branch, no second run starts, so there is no infinite loop.</li>
        <li><strong>Second review</strong> — a new review only starts when a person pushes new commits (a <code>synchronize</code> event) or reopens the pull request. After a merge, a push to <code>main</code> starts a run that reviews the latest commits.</li>
        <li><strong>Fork pull requests</strong> — skipped, because forks do not receive repository secrets.</li>
        <li><strong>Mention authors</strong> — only OWNER, MEMBER, or COLLABORATOR authors can trigger <code>@gakrcli</code>. Other comments are ignored.</li>
        <li><strong>Secrets</strong> — only <code>OPENAI_API_KEY</code> is needed. Do not add other provider keys to the workflow. Use repository variables for the endpoint and model.</li>
        <li><strong>Workflow changes</strong> — <code>GITHUB_TOKEN</code> cannot push changes to <code>.github/workflows/*</code>. Update workflow files through a pull request created by a user.</li>
      </ul>

      <h2 id="status">status and time limits</h2>
      <p>
        The Run GakrCLI step runs <code>gakrcli -p</code> with three output flags:
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">flag</th>
              <th scope="col">purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>--output-format text</code></td>
              <td>Prints the final result. Nothing is printed while the model is still working.</td>
            </tr>
            <tr>
              <td><code>--heartbeat 30s</code></td>
              <td>Prints a status line to stderr every 30 seconds while the run is quiet. This is not a debug log.</td>
            </tr>
            <tr>
              <td><code>--max-turns 50</code></td>
              <td>Stops the agent after 50 turns, so a tool loop cannot run forever.</td>
            </tr>
            <tr>
              <td><code>timeout-minutes: 15</code></td>
              <td>A GitHub Actions step limit. The step is cancelled after 15 minutes.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>A heartbeat line looks like this:</p>
      <pre><code>{`gakrcli: heartbeat elapsed=90s quiet=60s state=running phase=in_turn session=...`}</code></pre>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">field</th>
              <th scope="col">meaning</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>elapsed</code></td>
              <td>Time since the step started.</td>
            </tr>
            <tr>
              <td><code>quiet</code></td>
              <td>Time since the last activity.</td>
            </tr>
            <tr>
              <td><code>state</code></td>
              <td><code>starting</code>, <code>running</code>, <code>requires_action</code>, <code>idle</code>, or <code>shutting_down</code>.</td>
            </tr>
            <tr>
              <td><code>phase</code></td>
              <td>Where it is: <code>startup</code>, <code>loading_session</code>, <code>connecting_mcp</code>, <code>draining_commands</code>, <code>in_turn</code>, <code>waiting_for_permission</code>, <code>waiting_for_agents</code>, <code>flushing</code>, or <code>shutting_down</code>.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        Open the <strong>Run GakrCLI</strong> step log to see the heartbeat. If the step shows{' '}
        <code>phase=waiting_for_permission</code>, the run needs permission despite{' '}
        <code>--dangerously-skip-permissions</code>. If it shows <code>phase=in_turn</code> for a long time,
        the model call is slow or stalled. The 15-minute limit cancels the step in either case.
      </p>

      <h2 id="prompts">example prompts</h2>
      <p>
        Headless <code>gakrcli -p</code> loads prompt slash commands. You can use them in a local run or
        in the <code>run</code> line of a workflow step:
      </p>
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
              <td><code>/review 2</code></td>
              <td>Reviews pull request 2 with <code>gh pr view</code> and <code>gh pr diff</code>. Use it with no number to list open pull requests first.</td>
            </tr>
            <tr>
              <td><code>/security-review</code></td>
              <td>Runs a security review on the pending changes on the current branch.</td>
            </tr>
            <tr>
              <td><code>/pr-comments</code></td>
              <td>Fetches and formats the comments on a pull request with <code>gh</code>.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <pre><code>{`gakrcli -p "/review 2" --output-format text --dangerously-skip-permissions --heartbeat 30s --max-turns 50`}</code></pre>
      <p>
        These commands need only a prompt: <code>/review</code>, <code>/security-review</code>, and{' '}
        <code>/pr-comments</code>. Interactive-only commands such as <code>/install-github-app</code>,{' '}
        <code>/onboard-github</code>, and <code>/autofix-pr</code> print <code>Unknown skill</code> in
        headless mode because they need a terminal UI. Commands such as <code>/issue</code> and{' '}
        <code>/commit-push-pr</code> are removed from the public npm build.
      </p>
      <p>
        On Windows Git Bash, the shell can change <code>/review</code> into a file path. Set{' '}
        <code>MSYS2_ARG_CONV_EXCL='*'</code> or run the command from PowerShell or cmd.
      </p>

      <h2 id="troubleshooting">troubleshooting</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">symptom</th>
              <th scope="col">cause and fix</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>Codex auth is required for codexplan</code> or <code>Invalid API key</code></td>
              <td>The workflow did not set an OpenAI-compatible route or model. Check that <code>GAKR_CODE_USE_OPENAI</code>, <code>OPENAI_API_KEY</code>, <code>OPENAI_MODEL</code>, and the endpoint are set. Merge the updated workflow file.</td>
            </tr>
            <tr>
              <td>No output while Run GakrCLI is running</td>
              <td><code>--output-format text</code> prints only at the end. Read the heartbeat lines in the step log to see the current phase.</td>
            </tr>
            <tr>
              <td>Workflow did not start on a comment</td>
              <td>The workflows must be merged to the default branch. The comment author must be OWNER, MEMBER, or COLLABORATOR.</td>
            </tr>
            <tr>
              <td><code>gh pr create</code> permission error</td>
              <td>Turn on <strong>Allow GitHub Actions to create and approve pull requests</strong> in the repository Actions settings.</td>
            </tr>
            <tr>
              <td>Fork pull request run is skipped</td>
              <td>Expected. Fork pull requests do not receive repository secrets.</td>
            </tr>
            <tr>
              <td>The wizard finds an existing workflow</td>
              <td>The workflow file exists on the default branch or in an open pull request. Choose update, skip, or exit.</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        For provider setup and local testing, see the <a href="/docs/providers/">providers page</a> and the{' '}
        <a href="/docs/slash-commands/">slash commands</a> page.
      </p>
    </DocsLayout>
  )
}
