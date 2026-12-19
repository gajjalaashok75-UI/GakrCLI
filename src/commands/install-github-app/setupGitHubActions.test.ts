import { afterEach, beforeEach, expect, mock, test } from 'bun:test'
import type { GlobalConfig } from 'src/utils/config.js'
import {
  acquireSharedMutationLock,
  releaseSharedMutationLock,
} from '../../test/sharedMutationLock.js'

type BrowserModule = typeof import('../../utils/browser.js')
type ExecFileNoThrowModule = typeof import('../../utils/execFileNoThrow.js')

type ExecCall = {
  file: string
  args: string[]
}

type RealModules = {
  browser: BrowserModule
  execFileNoThrow: ExecFileNoThrowModule
}

const GAKR_WORKFLOW_PATH =
  'repos/owner/repo/contents/.github/workflows/gakrcli.yml'
const REVIEW_WORKFLOW_PATH =
  'repos/owner/repo/contents/.github/workflows/gakrcli-code-review.yml'

const execCalls: ExecCall[] = []
const openedUrls: string[] = []
let setupConfig: GlobalConfig
let realModules: RealModules | undefined

function execResult(stdout = '', code = 0, stderr = '') {
  return {
    code,
    stderr,
    stdout,
  }
}

async function importRealModules(): Promise<RealModules> {
  if (realModules) return realModules

  const cacheKey = `${Date.now()}-${Math.random()}`
  realModules = {
    browser: (await import(
      `../../utils/browser.ts?setup-actions-real-${cacheKey}`
    )) as BrowserModule,
    execFileNoThrow: (await import(
      `../../utils/execFileNoThrow.ts?setup-actions-real-${cacheKey}`
    )) as ExecFileNoThrowModule,
  }
  return realModules
}

function getWorkflowMessage(path: string): string | null {
  if (path === GAKR_WORKFLOW_PATH) return 'GakrCLI PR Assistant workflow'
  if (path === REVIEW_WORKFLOW_PATH) return 'GakrCLI Code Review workflow'
  return null
}

function isBranchName(value: string): boolean {
  return /^add-gakrcli-github-actions-\d+$/.test(value)
}

function workflowWritePaths(): string[] {
  return execCalls
    .filter(
      call =>
        call.args[0] === 'api' &&
        call.args[1] === '--method' &&
        call.args[2] === 'PUT' &&
        call.args[3]?.startsWith(
          'repos/owner/repo/contents/.github/workflows/',
        ),
    )
    .map(call => call.args[3])
}

function handleGhCommand(args: string[]) {
  if (args.join('\0') === ['api', 'repos/owner/repo', '--jq', '.id'].join('\0')) {
    return execResult('123')
  }
  if (
    args.join('\0') ===
    ['api', 'repos/owner/repo', '--jq', '.default_branch'].join('\0')
  ) {
    return execResult('main')
  }
  if (
    args.join('\0') ===
    [
      'api',
      'repos/owner/repo/git/ref/heads/main',
      '--jq',
      '.object.sha',
    ].join('\0')
  ) {
    return execResult('base-sha')
  }

  if (
    args.length === 8 &&
    args[0] === 'api' &&
    args[1] === '--method' &&
    args[2] === 'POST' &&
    args[3] === 'repos/owner/repo/git/refs' &&
    args[4] === '-f' &&
    args[5]?.startsWith('ref=refs/heads/') &&
    isBranchName(args[5].slice('ref=refs/heads/'.length)) &&
    args[6] === '-f' &&
    args[7] === 'sha=base-sha'
  ) {
    return execResult()
  }

  if (
    args.length === 4 &&
    args[0] === 'api' &&
    args[1] === GAKR_WORKFLOW_PATH &&
    args[2] === '--jq' &&
    args[3] === '.sha'
  ) {
    return execResult('', 1, 'Not Found')
  }

  if (
    args.length === 4 &&
    args[0] === 'api' &&
    args[1] === REVIEW_WORKFLOW_PATH &&
    args[2] === '--jq' &&
    args[3] === '.sha'
  ) {
    return execResult('', 1, 'Not Found')
  }

  if (
    args.length === 10 &&
    args[0] === 'api' &&
    args[1] === '--method' &&
    args[2] === 'PUT' &&
    getWorkflowMessage(args[3]) &&
    args[4] === '-f' &&
    args[5] === `message="${getWorkflowMessage(args[3])}"` &&
    args[6] === '-f' &&
    args[7]?.startsWith('content=') &&
    args[8] === '-f' &&
    args[9]?.startsWith('branch=') &&
    isBranchName(args[9].slice('branch='.length))
  ) {
    return execResult()
  }

  if (
    args.length === 7 &&
    args[0] === 'secret' &&
    args[1] === 'set' &&
    (args[2] === 'OPENAI_API_KEY' ||
      args[2] === 'GAKR_CODE_OAUTH_TOKEN' ||
      args[2] === 'MY_CUSTOM_KEY') &&
    args[3] === '--body' &&
    typeof args[4] === 'string' &&
    args[4].length > 0 &&
    args[5] === '--repo' &&
    args[6] === 'owner/repo'
  ) {
    return execResult()
  }

  throw new Error(`Unexpected gh call: ${args.join(' ')}`)
}

function installMocks(real: RealModules): void {
  mock.module('src/utils/config.js', () => ({
    saveGlobalConfig: mock((updater: (current: GlobalConfig) => GlobalConfig) => {
      setupConfig = updater(setupConfig)
    }),
  }))

  mock.module('../../utils/execFileNoThrow.js', () => ({
    ...real.execFileNoThrow,
    execFileNoThrow: mock(async (file: string, args: string[]) => {
      execCalls.push({ file, args })

      if (file === 'gh') {
        return handleGhCommand(args)
      }

      throw new Error(`Unexpected executable: ${file}`)
    }),
  }))

  mock.module('../../utils/browser.js', () => ({
    ...real.browser,
    openBrowser: mock(async (url: string) => {
      openedUrls.push(url)
    }),
  }))
}

async function importSetupGitHubActions() {
  return import(`./setupGitHubActions.ts?test-${Date.now()}-${Math.random()}`)
}

beforeEach(async () => {
  await acquireSharedMutationLock(
    'commands/install-github-app/setupGitHubActions.test.ts',
  )
  execCalls.length = 0
  openedUrls.length = 0
  setupConfig = { numStartups: 0, githubActionSetupCount: 0 } as GlobalConfig
  installMocks(await importRealModules())
})

afterEach(() => {
  try {
    mock.restore()
    if (realModules) {
      mock.module(
        '../../utils/execFileNoThrow.js',
        () => realModules!.execFileNoThrow,
      )
      mock.module('../../utils/browser.js', () => realModules!.browser)
    }
  } finally {
    releaseSharedMutationLock()
  }
})

test('setupGitHubActions creates only the selected review workflow', async () => {
  const { setupGitHubActions } = await importSetupGitHubActions()

  await setupGitHubActions(
    'owner/repo',
    'api-token',
    'OPENAI_API_KEY',
    () => {},
    false,
    ['gakrcli-review'],
    'api_key',
  )

  const secretSet = execCalls.find(call =>
    call.args.includes('secret') && call.args.includes('set'),
  )

  expect(workflowWritePaths()).toEqual([REVIEW_WORKFLOW_PATH])

  const workflowWrite = execCalls.find(
    call =>
      call.args[0] === 'api' &&
      call.args[1] === '--method' &&
      call.args[2] === 'PUT' &&
      call.args[3] === REVIEW_WORKFLOW_PATH,
  )
  const contentArg = workflowWrite?.args.find(arg => arg.startsWith('content='))
  const workflowText = Buffer.from(
    contentArg!.slice('content='.length),
    'base64',
  ).toString()
  expect(workflowText).toContain('npm i -g @gakr-gakr/gakrcli@0.6.1')
  expect(workflowText).toContain('node-version: 22')
  expect(workflowText).not.toContain('gakrcli-action')
  expect(workflowText).toContain('issues:')
  expect(workflowText).toContain('OPENAI_API_KEY: ${{ secrets.OPENAI_API_KEY }}')
  expect(workflowText).toContain('GAKR_CODE_USE_OPENAI: "1"')
  expect(workflowText).toContain('--heartbeat 30s')
  expect(workflowText).toContain('--max-turns 50')
  expect(workflowText).toContain('timeout-minutes: 15')
  expect(workflowText).not.toContain('ANTHROPIC_API_KEY')
  expect(workflowText).toContain('| tee "$RUNNER_TEMP/gakrcli-output.txt"')
  expect(workflowText).toContain('name: Post GakrCLI response')
  expect(workflowText).toContain('gh pr comment')
  expect(workflowText).toContain('gh issue comment')

  expect(secretSet?.args).toContain('OPENAI_API_KEY')
  expect(secretSet?.args).toContain('api-token')
  expect(openedUrls).toHaveLength(1)
  expect(openedUrls[0]).toContain(
    'https://github.com/owner/repo/compare/main...add-gakrcli-github-actions-',
  )
  expect(setupConfig.githubActionSetupCount).toBe(1)
})

test('setupGitHubActions applies a custom secret name and local provider env', async () => {
  const previousBaseUrl = process.env.OPENAI_BASE_URL
  const previousModel = process.env.OPENAI_MODEL
  process.env.OPENAI_BASE_URL = 'https://example.test/v1'
  process.env.OPENAI_MODEL = 'example-model'
  try {
    const { setupGitHubActions } = await importSetupGitHubActions()
    await setupGitHubActions(
      'owner/repo',
      'api-token',
      'MY_CUSTOM_KEY',
      () => {},
      false,
      ['gakrcli'],
      'api_key',
    )
  } finally {
    if (previousBaseUrl === undefined) {
      delete process.env.OPENAI_BASE_URL
    } else {
      process.env.OPENAI_BASE_URL = previousBaseUrl
    }
    if (previousModel === undefined) {
      delete process.env.OPENAI_MODEL
    } else {
      process.env.OPENAI_MODEL = previousModel
    }
  }

  const workflowWrite = execCalls.find(
    call =>
      call.args[0] === 'api' &&
      call.args[1] === '--method' &&
      call.args[2] === 'PUT' &&
      call.args[3] === GAKR_WORKFLOW_PATH,
  )
  const contentArg = workflowWrite?.args.find(arg => arg.startsWith('content='))
  const workflowText = Buffer.from(
    contentArg!.slice('content='.length),
    'base64',
  ).toString()
  expect(workflowText).toContain('${{ secrets.MY_CUSTOM_KEY }}')
  expect(workflowText).not.toContain('${{ secrets.OPENAI_API_KEY }}')
  expect(workflowText).toContain('OPENAI_BASE_URL: "https://example.test/v1"')
  expect(workflowText).toContain('OPENAI_MODEL: "example-model"')
  expect(workflowText).toContain('name: Post GakrCLI response')
  expect(workflowText).toContain('gh pr comment')

  const secretSet = execCalls.find(call =>
    call.args.includes('secret') && call.args.includes('set'),
  )
  expect(secretSet?.args).toContain('MY_CUSTOM_KEY')
})

test('setupGitHubActions skip mode configures the secret without workflow writes', async () => {
  const { setupGitHubActions } = await importSetupGitHubActions()

  await setupGitHubActions(
    'owner/repo',
    'oauth-token',
    'GAKR_CODE_OAUTH_TOKEN',
    () => {},
    true,
    ['gakrcli', 'gakrcli-review'],
    'oauth_token',
  )

  const branchCreates = execCalls.filter(call =>
    call.args.includes('repos/owner/repo/git/refs'),
  )
  const secretSet = execCalls.find(call =>
    call.args.includes('secret') && call.args.includes('set'),
  )

  expect(branchCreates).toHaveLength(0)
  expect(workflowWritePaths()).toEqual([])
  expect(openedUrls).toHaveLength(0)
  expect(secretSet?.args).toContain('GAKR_CODE_OAUTH_TOKEN')
  expect(secretSet?.args).toContain('oauth-token')
  expect(setupConfig.githubActionSetupCount).toBe(1)
})
