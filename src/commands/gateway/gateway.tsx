import * as React from 'react'
import type {
  LocalJSXCommandContext,
  LocalJSXCommandOnDone,
} from '../../types/command.js'
import {
  getGatewayStatusReport,
  startGateway,
  stopGateway,
} from '../../services/gateway/manager.js'

const USAGE =
  'Usage: /gateway [status|start|stop|configure]\n\n' +
  '  status      Show gateway status\n' +
  '  start       Start the gateway worker\n' +
  '  stop        Stop the gateway worker\n' +
  '  configure   Configure a platform (interactive)'

export async function call(
  onDone: LocalJSXCommandOnDone,
  _context: LocalJSXCommandContext,
  args: string,
): Promise<React.ReactNode> {
  const parts = args.trim() ? args.trim().split(/\s+/) : []
  const subcommand = (parts[0] ?? 'status').toLowerCase()

  if (subcommand === 'configure') {
    const { ConfigureGateway } = await import('./ConfigureGateway.js')
    return <ConfigureGateway onDone={onDone} />
  }

  try {
    let text: string
    if (subcommand === 'start') {
      text = await startGateway(parts[1])
    } else if (subcommand === 'stop') {
      text = await stopGateway()
    } else if (subcommand === 'status') {
      text = `${await getGatewayStatusReport()}\n\n${USAGE}`
    } else if (
      subcommand === 'help' ||
      subcommand === '-h' ||
      subcommand === '--help'
    ) {
      text = USAGE
    } else {
      text = `Unknown gateway subcommand: ${subcommand}\n${USAGE}`
    }
    onDone(text, { display: 'system' })
  } catch (error) {
    onDone(
      `Gateway error: ${error instanceof Error ? error.message : String(error)}`,
      { display: 'system' },
    )
  }
  return null
}
