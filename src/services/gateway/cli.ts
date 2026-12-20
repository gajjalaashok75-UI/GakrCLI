import {
  runInteractiveConfigure,
  summarizeConfig,
  type AskFn,
} from './configure.js'
import {
  getGatewayStatusReport,
  startGateway,
  stopGateway,
} from './manager.js'
import { runGatewayWorker } from './runtime.js'
import { listPlatforms } from './adapters/index.js'

function buildPlatformsSection(): string {
  return listPlatforms()
    .map(p => `  ${p.name.padEnd(11)}${p.hint}`)
    .join('\n')
}

function buildHelpText(): string {
  return `
GakrCLI Gateway — messaging platform bridge

USAGE
  gakrcli gateway [subcommand]

SUBCOMMANDS
  status      Show gateway and platform status (default)
  start       Start the gateway worker in the background
  stop        Stop the gateway worker
  configure   Configure a messaging platform (interactive)
  help        Show this help

PLATFORMS
${buildPlatformsSection()}

STATE
  ~/.gakrcli/gateway/<platform>/
`
}

const HELP_TEXT = buildHelpText()

function parsePlatformFlag(args: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!
    if (arg === '--platform' && i + 1 < args.length) {
      return args[i + 1]
    }
    if (arg.startsWith('--platform=')) {
      return arg.slice('--platform='.length)
    }
  }
  return undefined
}

function createStdinAsker(): { ask: AskFn; close: () => void } {
  let buffer = ''
  const queue: string[] = []
  let pending: { resolve: (line: string) => void } | null = null
  let ended = false

  const pushLine = (line: string) => {
    if (pending) {
      const current = pending
      pending = null
      current.resolve(line)
    } else {
      queue.push(line)
    }
  }

  const onData = (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      let line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.endsWith('\r')) line = line.slice(0, -1)
      pushLine(line)
      index = buffer.indexOf('\n')
    }
  }

  const onEnd = () => {
    ended = true
    if (buffer.length > 0) {
      pushLine(buffer)
      buffer = ''
    }
    if (pending) {
      const current = pending
      pending = null
      current.resolve('')
    }
  }

  process.stdin.setEncoding('utf8')
  process.stdin.on('data', onData)
  process.stdin.on('end', onEnd)
  process.stdin.resume()

  const ask: AskFn = async (question, options) => {
    const suffix = options?.defaultValue
      ? ` [${options.defaultValue}]`
      : ''
    process.stdout.write(`${question}${suffix}: `)
    let answer: string
    if (queue.length > 0) {
      answer = queue.shift()!
    } else if (ended) {
      answer = ''
    } else {
      answer = await new Promise<string>(resolve => {
        pending = { resolve }
      })
    }
    return answer.trim() || options?.defaultValue || ''
  }

  return {
    ask,
    close: () => {
      process.stdin.off('data', onData)
      process.stdin.off('end', onEnd)
      process.stdin.pause()
    },
  }
}

async function configureCli(): Promise<void> {
  if (!process.stdin.isTTY) {
    const asker = createStdinAsker()
    try {
      const config = await runInteractiveConfigure(asker.ask, {
        onInfo: message => console.log(message),
      })
      console.log('')
      console.log(summarizeConfig(config))
    } finally {
      asker.close()
    }
    return
  }
  const React = (await import('react')).default
  const { render } = await import('../../ink.js')
  const { AppStateProvider } = await import('../../state/AppState.js')
  const { KeybindingSetup } = await import('../../keybindings/KeybindingProviderSetup.js')
  const { ConfigureGateway } = await import('../../commands/gateway/ConfigureGateway.js')
  let resolveDone!: () => void
  const donePromise = new Promise<void>(resolve => {
    resolveDone = resolve
  })
  const { unmount } = await render(
    React.createElement(
      AppStateProvider,
      null,
      React.createElement(
        KeybindingSetup,
        null,
        React.createElement(ConfigureGateway, {
          onDone: () => {
            unmount()
            resolveDone()
          },
        }),
      ),
    ),
    { exitOnCtrlC: true },
  )
  await donePromise
}

export async function gatewayMain(args: string[]): Promise<void> {
  const subcommand = args[0] || 'status'

  switch (subcommand) {
    case 'start':
      console.log(await startGateway(args[1]))
      break
    case 'stop':
      console.log(await stopGateway())
      break
    case 'status':
      console.log(`${await getGatewayStatusReport()}\n\n${HELP_TEXT}`)
      break
    case 'configure':
      await configureCli()
      break
    case 'run':
      // Internal worker entry used by `gakrcli gateway start`.
      await runGatewayWorker(parsePlatformFlag(args.slice(1)))
      break
    case '--help':
    case '-h':
    case 'help':
      console.log(HELP_TEXT)
      break
    default:
      console.error(`Unknown gateway subcommand: ${subcommand}`)
      console.log(HELP_TEXT)
      process.exitCode = 1
  }
}
