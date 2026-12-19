// Manual setup guide on the project web site. The old
// gajjalaashok75-UI/gakrcli-action repo and the gakrcli.com/code.gakrcli.com
// docs do not exist for this build. There is no cloud server or Anthropic
// config for those remote URLs, so do not link to them.
export const PR_TITLE = 'Add GakrCLI GitHub Workflow'

export const GITHUB_ACTION_SETUP_DOCS_URL =
  'https://gakrcli.netlify.app/docs/github-actions/'

// Mention workflow: runs when @gakrcli is mentioned in an issue, pull request,
// review comment, or review. It installs the published CLI with npm and runs
// it headless. No external GitHub App or action repo is needed.
export const WORKFLOW_CONTENT = `name: GakrCLI

on:
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
  issues:
    types: [opened, assigned]
  pull_request_review:
    types: [submitted]

jobs:
  gakrcli:
    if: |
      (github.event_name == 'issue_comment' && contains(github.event.comment.body, '@gakrcli') && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.comment.author_association)) ||
      (github.event_name == 'pull_request_review_comment' && contains(github.event.comment.body, '@gakrcli') && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.comment.author_association)) ||
      (github.event_name == 'pull_request_review' && contains(github.event.review.body, '@gakrcli') && contains(fromJSON('["OWNER","MEMBER","COLLABORATOR"]'), github.event.review.author_association)) ||
      (github.event_name == 'issues' && (contains(github.event.issue.body, '@gakrcli') || contains(github.event.issue.title, '@gakrcli')))
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
      issues: write
      actions: read # Required for GakrCLI to read CI results on PRs
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Checkout pull request branch
        if: github.event_name == 'pull_request_review_comment' || github.event_name == 'pull_request_review' || (github.event_name == 'issue_comment' && github.event.issue.pull_request)
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: gh pr checkout \${{ github.event.pull_request.number || github.event.issue.number }}

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install GakrCLI
        run: npm i -g @gakr-gakr/gakrcli@0.6.1

      - name: Run GakrCLI
        timeout-minutes: 15
        env:
          # Use the repository secret named below.
          # The wizard stores your key as OPENAI_API_KEY for OpenAI-compatible
          # providers (OpenAI, NVIDIA NIM, OpenRouter, DeepSeek, and others).
          # Set the repository variables GAKRCLI_BASE_URL and GAKRCLI_MODEL to
          # target a custom endpoint or model.
          # Progress: --heartbeat 30s prints a status line every 30s while quiet.
          # The step stops after 15 minutes.
          # Cloud OAuth is not available here: there is no cloud server or
          # Anthropic config for that remote URL.
          GAKR_CODE_USE_OPENAI: "1"
          OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
          NVIDIA_API_KEY: \${{ secrets.OPENAI_API_KEY }}
          OPENAI_BASE_URL: "\${{ vars.GAKRCLI_BASE_URL }}"
          OPENAI_MODEL: "\${{ vars.GAKRCLI_MODEL || 'gpt-4o' }}"
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          set -o pipefail
          gakrcli -p "You are GakrCLI running in GitHub Actions for \${{ github.repository }}. Event: \${{ github.event_name }}. Read the event payload at \$GITHUB_EVENT_PATH. Follow the @gakrcli request in the issue, pull request, or comment. Inspect the repository, make the needed changes, run the relevant checks. If the event comes from a pull request, push changes to that pull request branch; otherwise commit the changes to a new branch and open a pull request with gh. If no code change is needed, explain your findings in your final answer; the workflow posts it as a comment." --output-format text --dangerously-skip-permissions --heartbeat 30s --max-turns 50 | tee "$RUNNER_TEMP/gakrcli-output.txt"

      - name: Open pull request for changes
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          if [ -n "\$(git status --porcelain)" ]; then
            git config user.name "gakrcli[bot]"
            git config user.email "gakrcli[bot]@users.noreply.github.com"
            branch="gakrcli/update-\${{ github.run_id }}"
            git checkout -b "\$branch"
            git add -A
            git commit -m "Apply GakrCLI changes"
            git push origin "\$branch"
            gh pr create --title "GakrCLI changes" --body "Changes made by GakrCLI." --base "\${{ github.event.repository.default_branch }}" --head "\$branch"
          fi

      - name: Post GakrCLI response
        if: always()
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          if [ ! -s "$RUNNER_TEMP/gakrcli-output.txt" ]; then
            exit 0
          fi
          number="\${{ github.event.pull_request.number || github.event.issue.number }}"
          if [ -z "\$number" ]; then
            exit 0
          fi
          is_pr="\${{ github.event_name == 'pull_request' || github.event_name == 'pull_request_review' || github.event_name == 'pull_request_review_comment' || github.event.issue.pull_request != null }}"
          if [ "\$is_pr" = "true" ]; then
            gh pr comment "\$number" --body-file "$RUNNER_TEMP/gakrcli-output.txt"
          else
            gh issue comment "\$number" --body-file "$RUNNER_TEMP/gakrcli-output.txt"
          fi
`

export const PR_BODY = `## 🤖 Installing GakrCLI GitHub Actions

This PR adds GitHub Actions workflow files that enable GakrCLI in this repository.

### What is GakrCLI?

[GakrCLI](https://www.npmjs.com/package/@gakr-gakr/gakrcli) is an AI coding agent that can help with:
- Bug fixes and improvements
- Documentation updates
- Implementing new features
- Code reviews and suggestions
- Writing tests
- And more!

### How it works

After you merge this PR:
- Mention \`@gakrcli\` in an issue or pull request comment. The mentioning workflow runs GakrCLI and opens a pull request when it makes changes.
- Open a new pull request. The auto workflow reviews it and can push fixes.
- Open a new issue. The auto workflow fixes the issue and opens a pull request.
- Push to the main branch. The auto workflow checks the change and reports findings.

Each workflow installs the published CLI with \`npm i -g @gakr-gakr/gakrcli\` and runs it headless with \`gakrcli -p\`. No external GitHub App or action repository is needed.\n\nThe workflows use an OpenAI-compatible provider. The wizard stores the API key as the \`OPENAI_API_KEY\` secret. For a custom endpoint or model (for example NVIDIA NIM), set the repository variables \`GAKRCLI_BASE_URL\` and \`GAKRCLI_MODEL\`.

### Important Notes

- **These workflows do not take effect until this PR is merged**
- The workflows run only on the repository's own branch. Fork pull requests do not receive repository secrets
- GakrCLI gets access to the issue or pull request context, files, and diffs

### Security

- The API key is stored as a GitHub Actions secret
- Only users with write access can trigger the mention workflow
- All GakrCLI runs are stored in the GitHub Actions run history
- GakrCLI can write files, commit, and open pull requests in this repository

### Cloud note

This setup does not use a cloud OAuth server. There is no cloud server or Anthropic config for the old remote URLs, so the workflow uses the repository secret directly.

After merging this PR, mention \`@gakrcli\` in a comment on any issue or pull request to get started.\n\nFull guide: ${GITHUB_ACTION_SETUP_DOCS_URL}`

// Auto workflow: handles new pull requests, new issues, and pushes to main.
// It installs the published CLI with npm and runs it headless. The old
// code-review plugin marketplace URL does not exist for this build.
export const CODE_REVIEW_PLUGIN_WORKFLOW_CONTENT = `name: GakrCLI Auto

on:
  pull_request:
    types: [opened, synchronize, ready_for_review, reopened]
  issues:
    types: [opened]
  push:
    branches: [main]
    # Change this branch name if your default branch is not main.

jobs:
  gakrcli-auto:
    # Fork pull requests do not receive repository secrets, so skip them.
    if: github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    permissions:
      contents: write
      pull-requests: write
      issues: write
      actions: read

    steps:
      - name: Checkout repository
        uses: actions/checkout@v4
        with:
          fetch-depth: 0

      - name: Checkout pull request branch
        if: github.event_name == 'pull_request' && github.event.pull_request.head.repo.full_name == github.repository
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: gh pr checkout \${{ github.event.pull_request.number }}

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install GakrCLI
        run: npm i -g @gakr-gakr/gakrcli@0.6.1

      - name: Run GakrCLI
        timeout-minutes: 15
        env:
          # Use the repository secret named below.
          # The wizard stores your key as OPENAI_API_KEY for OpenAI-compatible
          # providers (OpenAI, NVIDIA NIM, OpenRouter, DeepSeek, and others).
          # Set the repository variables GAKRCLI_BASE_URL and GAKRCLI_MODEL to
          # target a custom endpoint or model.
          # Progress: --heartbeat 30s prints a status line every 30s while quiet.
          # The step stops after 15 minutes.
          # Cloud OAuth is not available here: there is no cloud server or
          # Anthropic config for that remote URL.
          GAKR_CODE_USE_OPENAI: "1"
          OPENAI_API_KEY: \${{ secrets.OPENAI_API_KEY }}
          NVIDIA_API_KEY: \${{ secrets.OPENAI_API_KEY }}
          OPENAI_BASE_URL: "\${{ vars.GAKRCLI_BASE_URL }}"
          OPENAI_MODEL: "\${{ vars.GAKRCLI_MODEL || 'gpt-4o' }}"
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          set -o pipefail
          gakrcli -p "You are GakrCLI running in GitHub Actions for \${{ github.repository }}. Event: \${{ github.event_name }}. Read the event payload at \$GITHUB_EVENT_PATH. For a pull_request event: review the pull request diff, and if you find clear bugs, fix them, run the relevant checks, commit, and push to the pull request branch. For an issues event: read the new issue, fix the problem in the repository, run the relevant checks, commit the changes to a new branch, and open a pull request with gh. For a push event: review the latest commits on the default branch, run the relevant checks, and report problems. Open a fix pull request only when the fix is clear. Always explain your review and what you changed in your final answer; the workflow posts it as a comment. Do not ask questions; make the best decision." --output-format text --dangerously-skip-permissions --heartbeat 30s --max-turns 50 | tee "$RUNNER_TEMP/gakrcli-output.txt"

      - name: Open pull request for changes
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          if [ -n "\$(git status --porcelain)" ]; then
            git config user.name "gakrcli[bot]"
            git config user.email "gakrcli[bot]@users.noreply.github.com"
            branch="gakrcli/update-\${{ github.run_id }}"
            git checkout -b "\$branch"
            git add -A
            git commit -m "Apply GakrCLI changes"
            git push origin "\$branch"
            gh pr create --title "GakrCLI changes" --body "Changes made by GakrCLI." --base "\${{ github.event.repository.default_branch }}" --head "\$branch"
          fi

      - name: Post GakrCLI response
        if: always()
        env:
          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}
        run: |
          if [ ! -s "$RUNNER_TEMP/gakrcli-output.txt" ]; then
            exit 0
          fi
          number="\${{ github.event.pull_request.number || github.event.issue.number }}"
          if [ -z "\$number" ]; then
            exit 0
          fi
          is_pr="\${{ github.event_name == 'pull_request' || github.event_name == 'pull_request_review' || github.event_name == 'pull_request_review_comment' || github.event.issue.pull_request != null }}"
          if [ "\$is_pr" = "true" ]; then
            gh pr comment "\$number" --body-file "$RUNNER_TEMP/gakrcli-output.txt"
          else
            gh issue comment "\$number" --body-file "$RUNNER_TEMP/gakrcli-output.txt"
          fi
`
