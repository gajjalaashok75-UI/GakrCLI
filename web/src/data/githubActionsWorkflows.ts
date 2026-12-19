export const MENTION_WORKFLOW = `name: GakrCLI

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

export const AUTO_WORKFLOW = `name: GakrCLI Auto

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
