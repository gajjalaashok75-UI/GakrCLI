#!/usr/bin/env node
/**
 * Latency benchmark for the computer-use MCP surface.
 *
 *   node scripts/cu-bench.mjs [iterations] [--json]
 *
 * Every number in COMPUTER_USE_REPORT.md comes from this script: it drives
 * the built server over stdio, so the timings include the tool layer (gates,
 * verification, screenshot bookkeeping), not just the platform call.
 */
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, 'dist', 'cli.mjs')
const args = process.argv.slice(2)
const asJson = args.includes('--json')
const iters = Number(args.find(arg => /^\d+$/.test(arg)) ?? 5)

if (!existsSync(cli)) {
  console.error(`Missing ${cli} — run "bun run build" first.`)
  process.exit(1)
}

const proc = spawn(process.execPath, [cli, '--computer-use-mcp'], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
})
let buffer = ''
const pending = new Map()
proc.stdout.on('data', chunk => {
  buffer += chunk.toString()
  let index
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).trim()
    buffer = buffer.slice(index + 1)
    if (!line) continue
    try {
      const message = JSON.parse(line)
      const resolver = pending.get(message.id)
      if (resolver) {
        pending.delete(message.id)
        resolver(message)
      }
    } catch {}
  }
})

let nextId = 1
function rpc(method, params) {
  const id = nextId++
  return new Promise(resolve => {
    pending.set(id, resolve)
    proc.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
    )
  })
}

await rpc('initialize', {
  protocolVersion: '2024-11-05',
  capabilities: {},
  clientInfo: { name: 'cu-bench', version: '1' },
})
proc.stdin.write(
  `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
)

async function call(name, callArgs) {
  const started = performance.now()
  const response = await rpc('tools/call', { name, arguments: callArgs })
  return { ms: performance.now() - started, isError: response.result?.isError === true }
}

await call('request_access', {
  reason: 'benchmark',
  apps: ['Terminal', 'xterm'],
  clipboardRead: true,
  clipboardWrite: true,
})
await call('screenshot', {})

const plan = [
  ['screenshot', {}],
  ['zoom', { region: [0, 0, 640, 400] }],
  ['mouse_move', { coordinate: [300, 300] }],
  ['left_click', { coordinate: [100, 100] }],
  ['cursor_position', {}],
  ['type', { text: 'a' }],
  ['key', { text: 'shift+a' }],
  [
    'scroll',
    { coordinate: [100, 100], scroll_direction: 'down', scroll_amount: 1 },
  ],
]

const rows = []
for (const [name, callArgs] of plan) {
  const samples = []
  for (let i = 0; i < iters; i++) {
    const result = await call(name, callArgs)
    if (!result.isError) samples.push(result.ms)
  }
  samples.sort((a, b) => a - b)
  const percentile = q =>
    samples.length
      ? Number(samples[Math.min(samples.length - 1, Math.floor(q * samples.length))].toFixed(1))
      : null
  rows.push({
    tool: name,
    samples: samples.length,
    p50: percentile(0.5),
    p90: percentile(0.9),
    min: samples.length ? Number(samples[0].toFixed(1)) : null,
  })
}

proc.kill()

if (asJson) {
  console.log(
    JSON.stringify({ platform: process.platform, iterations: iters, rows }, null, 2),
  )
} else {
  console.log(
    'tool'.padEnd(16),
    'n'.padStart(3),
    'p50'.padStart(9),
    'p90'.padStart(9),
    'min'.padStart(9),
  )
  for (const row of rows) {
    console.log(
      row.tool.padEnd(16),
      String(row.samples).padStart(3),
      String(row.p50).padStart(9),
      String(row.p90).padStart(9),
      String(row.min).padStart(9),
    )
  }
}
