#!/usr/bin/env node
/**
 * Computer-use smoke test: drives the real MCP server over stdio and asserts
 * what each tool actually returns. Runs on Linux, Windows and macOS — the
 * point is to exercise the platform backends that unit tests can only read.
 *
 *   node scripts/cu-smoke.mjs [--json] [--verbose]
 *
 * Exits 0 when every check passes or is skipped for a documented reason,
 * 1 when any check fails. "Skipped" is reserved for the OS refusing the
 * action (macOS Accessibility, Windows UIPI, a missing X server) — never for
 * a tool that reports success without doing anything.
 */
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The full cross-platform surface. A tool disappearing is a regression. */
const EXPECTED_TOOLS = [
  'request_access',
  'screenshot',
  'zoom',
  'left_click',
  'double_click',
  'triple_click',
  'right_click',
  'middle_click',
  'type',
  'key',
  'scroll',
  'left_click_drag',
  'mouse_move',
  'open_application',
  'switch_display',
  'list_granted_applications',
  'read_clipboard',
  'write_clipboard',
  'wait',
  'cursor_position',
  'hold_key',
  'left_mouse_down',
  'left_mouse_up',
  'computer_batch',
]

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const cli = join(root, 'dist', 'cli.mjs')
const argv = process.argv.slice(2)
const asJson = argv.includes('--json')
const verbose = argv.includes('--verbose')

if (!existsSync(cli)) {
  console.error(`Missing ${cli} — run "bun run build" first.`)
  process.exit(1)
}

/** Errors that mean "this OS will not let us do that", not "the tool broke". */
const ENVIRONMENT_LIMITS = [
  /not authorized|accessibility|assistive|permission|denied/i,
  /cannot open display|no display|DISPLAY is not set|Wayland/i,
  /screen capture|TCC/i,
  /elevated|UIPI|integrity level/i,
  /no X11 event probe/,
  /no window probe/,
]

class McpClient {
  constructor(proc) {
    this.proc = proc
    this.buffer = ''
    this.pending = new Map()
    this.nextId = 1
    proc.stdout.on('data', chunk => this.#onData(chunk))
    proc.stderr.on('data', chunk => {
      if (verbose) process.stderr.write(chunk)
    })
  }

  #onData(chunk) {
    this.buffer += chunk.toString()
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let message
      try {
        message = JSON.parse(line)
      } catch {
        if (verbose) console.error(`non-JSON on stdout: ${line}`)
        continue
      }
      const resolver = this.pending.get(message.id)
      if (resolver) {
        this.pending.delete(message.id)
        resolver(message)
      }
    }
  }

  request(method, params) {
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${method} timed out`)),
        30_000,
      )
      this.pending.set(id, message => {
        clearTimeout(timer)
        if (message.error) reject(new Error(JSON.stringify(message.error)))
        else resolve(message.result)
      })
      this.proc.stdin.write(
        `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`,
      )
    })
  }

  async call(name, args) {
    const result = await this.request('tools/call', {
      name,
      arguments: args ?? {},
    })
    const texts = (result.content ?? [])
      .filter(part => part.type === 'text')
      .map(part => part.text)
    return {
      isError: result.isError === true,
      text: texts.join(' / '),
      images: (result.content ?? []).filter(part => part.type === 'image'),
    }
  }
}

const results = []

function record(name, status, detail) {
  results.push({ name, status, detail })
  if (!asJson) {
    const tag = status.toUpperCase().padEnd(5)
    console.log(`${tag} ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function limitReason(error) {
  const text = String(error)
  return ENVIRONMENT_LIMITS.find(pattern => pattern.test(text))
}

async function check(name, fn) {
  try {
    const detail = await fn()
    record(name, 'pass', detail)
  } catch (error) {
    const limit = limitReason(error)
    if (limit) record(name, 'skip', `environment: ${limit}`)
    else record(name, 'fail', error instanceof Error ? error.message : String(error))
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function hasCommand(name) {
  return spawnSync('sh', ['-c', `command -v ${name}`], {
    stdio: 'ignore',
  }).status === 0
}

/**
 * An `xev` window at a known place on the display. Every event it receives is
 * printed with the button number and a millisecond timestamp, so the run can
 * assert what the X server actually delivered — a tool saying "Clicked." only
 * proves the tool ran.
 *
 * Returns null when the platform has no equivalent probe, which is reported as
 * a skip rather than a pass.
 */
async function startEventProbe() {
  if (process.platform !== 'linux' || !hasCommand('xev')) return null
  // A probe left behind by an interrupted run would answer the focus search
  // below and steal the keyboard checks. Only this exact geometry is ours.
  spawnSync('pkill', ['-f', 'xev -geometry 400x300+500+300'], {
    stdio: 'ignore',
  })
  // stdbuf keeps xev's stdout line-buffered; without it a killed process
  // loses whatever the C library was still holding.
  const command = hasCommand('stdbuf')
    ? ['stdbuf', '-oL', 'xev', '-geometry', '400x300+500+300']
    : ['xev', '-geometry', '400x300+500+300']
  const child = spawn(command[0], command.slice(1), {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
  })
  let buffer = ''
  child.stdout.on('data', chunk => {
    buffer += chunk.toString()
  })
  await sleep(1200)
  // xev announces its own window ids on startup: "Outer window is 0x600001".
  // Searching by name instead picks up any stale probe on the display, and a
  // focus on a dead window is silently a no-op — which made the hold_key
  // check fail for reasons that had nothing to do with the tool.
  const outer = /Outer window is (0x[0-9a-f]+)/i.exec(buffer)
  const windowId = outer ? String(Number.parseInt(outer[1], 16)) : ''
  return {
    /** Centre of the probe window, in screen px (1:1 under Xvfb). */
    point: [700, 450],
    focus: () => {
      if (!windowId) return false
      return (
        spawnSync('xdotool', ['windowfocus', windowId], {
          encoding: 'utf8',
        }).status === 0
      )
    },
    read: () => buffer,
    clear: () => {
      buffer = ''
    },
    stop: () => {
      try {
        child.kill('SIGTERM')
      } catch {}
    },
  }
}

/** Split `xev` output into events with their button/keycode and timestamp. */
function parseXev(text) {
  const events = []
  for (const block of text.split(/\n(?=[A-Za-z]+ event,)/)) {
    const kind = /^([A-Za-z]+) event,/.exec(block)
    if (!kind) continue
    const time = /time (\d+)/.exec(block)
    const button = /button (\d+)/.exec(block)
    const keycode = /keycode (\d+)/.exec(block)
    events.push({
      type: kind[1],
      time: time ? Number(time[1]) : null,
      button: button ? Number(button[1]) : null,
      keycode: keycode ? Number(keycode[1]) : null,
    })
  }
  return events
}

/** Count windows a class name matches — an OS-visible "did an app appear". */
function windowCount(windowClass) {
  if (process.platform !== 'linux' || !hasCommand('xdotool')) return null
  const result = spawnSync('xdotool', ['search', '--class', windowClass], {
    encoding: 'utf8',
  })
  if (result.status !== 0) return 0
  return result.stdout.split('\n').filter(Boolean).length
}


/** Count pixels that are strongly magenta — the marker colour the check plants. */
function magentaPixels(file, rect) {
  const crop = `${rect.width}x${rect.height}+${rect.x}+${rect.y}`
  const result = spawnSync(
    'convert',
    [file, '-crop', crop, '+repage', '-colors', '16', '-format', '%c', 'histogram:info:-'],
    { encoding: 'utf8' },
  )
  if (result.status !== 0) return null
  let total = 0
  for (const line of result.stdout.split('\n')) {
    const match = /^\s*(\d+):\s*\((\d+),(\d+),(\d+)/.exec(line)
    if (!match) continue
    const [, count, r, g, b] = match.map(Number)
    if (r > 180 && b > 180 && g < 90) total += count
  }
  return total
}

/** Display size in screen px, so a scaled screenshot can be mapped back. */
function displaySize() {
  const result = spawnSync('xdotool', ['getdisplaygeometry'], {
    encoding: 'utf8',
  })
  const match = /(\d+)\s+(\d+)/.exec(result.stdout ?? '')
  return match ? { width: Number(match[1]), height: Number(match[2]) } : null
}

const proc = spawn(process.execPath, [cli, '--computer-use-mcp'], {
  stdio: ['pipe', 'pipe', 'pipe'],
  env: process.env,
})
const client = new McpClient(proc)

try {
  await client.request('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'cu-smoke', version: '1' },
  })
  proc.stdin.write(
    `${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`,
  )

  const tools = (await client.request('tools/list', {})).tools
  await check('tools/list exposes the computer-use surface', async () => {
    const names = new Set(tools.map(tool => tool.name))
    const missing = EXPECTED_TOOLS.filter(name => !names.has(name))
    expect(missing.length === 0, `missing tools: ${missing.join(', ')}`)
    return `${tools.length} tools, all ${EXPECTED_TOOLS.length} expected present`
  })

  await check('request_access grants an app', async () => {
    const response = await client.call('request_access', {
      reason: 'computer-use smoke test',
      // uxterm is granted separately from xterm so the open_application check
      // can prove a *new* window appeared even when an xterm is already up.
      apps: ['Terminal', 'xterm', 'uxterm'],
      clipboardRead: true,
      clipboardWrite: true,
    })
    expect(!response.isError, response.text)
    expect(/granted/i.test(response.text), response.text.slice(0, 120))
    return response.text.slice(0, 80)
  })

  await check('screenshot returns a JPEG of the expected shape', async () => {
    const response = await client.call('screenshot')
    expect(!response.isError, response.text)
    expect(response.images.length === 1, 'no image content')
    const bytes = Buffer.from(response.images[0].data, 'base64')
    expect(bytes.length > 5000, `image is only ${bytes.length} bytes`)
    expect(bytes[0] === 0xff && bytes[1] === 0xd8, 'not a JPEG')
    return `${Math.round(bytes.length / 1024)} KiB, ${response.images[0].mimeType}`
  })

  await check('cursor_position reports a point', async () => {
    const response = await client.call('cursor_position')
    expect(!response.isError, response.text)
    const match = /(\d+)[^\d]+(\d+)/.exec(response.text)
    expect(match, response.text.slice(0, 120))
    return `${match[1]},${match[2]}`
  })

  await check('mouse_move lands on the requested point', async () => {
    const response = await client.call('mouse_move', { coordinate: [40, 40] })
    expect(!response.isError, response.text)
    const after = await client.call('cursor_position')
    const match = /(\d+)[^\d]+(\d+)/.exec(after.text)
    expect(match, after.text.slice(0, 120))
    expect(
      Math.abs(Number(match[1]) - 40) <= 2 && Math.abs(Number(match[2]) - 40) <= 2,
      `pointer at ${match[1]},${match[2]} after moving to 40,40`,
    )
    return `${match[1]},${match[2]}`
  })

  await check('left_click reports success', async () => {
    const response = await client.call('left_click', { coordinate: [40, 40] })
    expect(!response.isError, response.text)
    return 'ok'
  })

  await check('scroll reports success', async () => {
    const response = await client.call('scroll', {
      coordinate: [40, 40],
      scroll_direction: 'down',
      scroll_amount: 2,
    })
    expect(!response.isError, response.text)
    return 'ok'
  })

  await check('scroll rejects an unknown direction', async () => {
    const response = await client.call('scroll', {
      coordinate: [40, 40],
      scroll_direction: 'diagonal',
      scroll_amount: 1,
    })
    expect(response.isError, 'unknown direction was accepted')
    return 'rejected'
  })

  await check('key rejects an unknown key name', async () => {
    const response = await client.call('key', { text: 'notakey' })
    expect(response.isError, 'unknown key name was reported as success')
    return 'rejected'
  })

  await check('type rejects missing text', async () => {
    const response = await client.call('type', {})
    expect(response.isError, 'missing text was accepted')
    return 'rejected'
  })

  await check('wait accepts a short pause', async () => {
    const response = await client.call('wait', { duration: 0.2 })
    expect(!response.isError, response.text)
    return 'ok'
  })

  await check('wait rejects an absurd duration', async () => {
    const response = await client.call('wait', { duration: 10_000 })
    expect(response.isError, 'long wait was accepted')
    return 'rejected'
  })

  await check('clipboard round-trips text', async () => {
    const token = `cu-smoke-${Date.now()}`
    const wrote = await client.call('write_clipboard', { text: token })
    expect(!wrote.isError, wrote.text)
    const read = await client.call('read_clipboard')
    expect(!read.isError, read.text)
    expect(read.text.includes(token), `clipboard read "${read.text.slice(0, 60)}"`)
    return 'round-trip'
  })

  await check('zoom returns a cropped image', async () => {
    const shot = await client.call('screenshot')
    expect(!shot.isError, shot.text)
    const response = await client.call('zoom', { region: [0, 0, 320, 200] })
    expect(!response.isError, response.text)
    expect(response.images.length === 1, 'no image content')
    const bytes = Buffer.from(response.images[0].data, 'base64')
    expect(bytes.length > 1000, `zoom image is only ${bytes.length} bytes`)
    return `${Math.round(bytes.length / 1024)} KiB`
  })

  await check('zoom rejects a region larger than the screenshot', async () => {
    const response = await client.call('zoom', {
      region: [0, 0, 99_999, 99_999],
    })
    expect(response.isError, 'out-of-bounds region was accepted')
    return 'rejected'
  })

  await check('left_click_drag moves with the button held', async () => {
    const response = await client.call('left_click_drag', {
      start_coordinate: [80, 80],
      coordinate: [200, 160],
    })
    expect(!response.isError, response.text)
    const after = await client.call('cursor_position')
    const match = /(\d+)[^\d]+(\d+)/.exec(after.text)
    expect(match, after.text.slice(0, 120))
    expect(
      Math.abs(Number(match[1]) - 200) <= 3 &&
        Math.abs(Number(match[2]) - 160) <= 3,
      `pointer at ${match[1]},${match[2]} after dragging to 200,160`,
    )
    return `${match[1]},${match[2]}`
  })

  await check('computer_batch runs a short action list', async () => {
    const response = await client.call('computer_batch', {
      actions: [
        { action: 'mouse_move', coordinate: [60, 60] },
        { action: 'wait', duration: 0.1 },
      ],
    })
    expect(!response.isError, response.text)
    return 'ok'
  })

  await check('computer_batch rejects a non-batchable action', async () => {
    const response = await client.call('computer_batch', {
      actions: [{ action: 'request_access' }],
    })
    expect(response.isError, 'request_access was allowed inside a batch')
    return 'rejected'
  })

  await check('screenshot works after the input round-trip', async () => {
    const response = await client.call('screenshot')
    expect(!response.isError, response.text)
    expect(response.images.length === 1, 'no image content')
    return 'ok'
  })

  await check('screenshot blanks an ungranted window', async () => {
    if (process.platform !== 'linux' || !hasCommand('convert')) {
      throw new Error('no redaction probe on this platform')
    }
    // A magenta window nobody granted. If the redaction pass works, not one
    // magenta pixel survives into the JPEG the model receives.
    const secret = spawn(
      'xmessage',
      [
        '-bg',
        '#ff00ff',
        '-fg',
        '#ff00ff',
        '-geometry',
        '320x200+820+120',
        'ungranted secret',
      ],
      { stdio: 'ignore' },
    )
    try {
      await sleep(1500)
      const response = await client.call('screenshot')
      expect(!response.isError, response.text)
      expect(response.images.length === 1, 'no image content')
      // The tool words this as "Blacked out windows from …" — match the
      // outcome, not one phrasing.
      expect(
        /blacked out|redact/i.test(response.text),
        `screenshot did not report redaction: ${response.text.slice(0, 160)}`,
      )

      const file = join(tmpdir(), `cu-redaction-${Date.now()}.jpg`)
      writeFileSync(file, Buffer.from(response.images[0].data, 'base64'))
      const probe = spawnSync('convert', [file, '-format', '%w %h', 'info:-'], {
        encoding: 'utf8',
      })
      const dims = /(\d+)\s+(\d+)/.exec(probe.stdout ?? '')
      const screen = displaySize()
      expect(dims && screen, 'could not read image or display size')
      const scaleX = Number(dims[1]) / screen.width
      const scaleY = Number(dims[2]) / screen.height
      const rect = {
        x: Math.round(820 * scaleX),
        y: Math.round(120 * scaleY),
        width: Math.round(320 * scaleX),
        height: Math.round(200 * scaleY),
      }
      const magenta = magentaPixels(file, rect)
      rmSync(file, { force: true })
      expect(magenta !== null, 'histogram failed')
      expect(magenta === 0, `${magenta} ungranted pixels reached the model`)
      return 'no ungranted pixels in the capture'
    } finally {
      secret.kill('SIGTERM')
    }
  })

  // ── OS-observable input verification ────────────────────────────────
  // Everything above proves a tool reported success. These prove the X server
  // received the button/key events the tool claims to have sent.
  const probe = await startEventProbe()

  /** Run one action against the probe window and return the events it saw. */
  async function eventsAfter(action) {
    requireProbe().clear()
    await action()
    await sleep(250)
    return parseXev(probe.read())
  }

  function requireProbe() {
    if (!probe) {
      throw new Error('no X11 event probe available on this platform')
    }
    return probe
  }

  await check('right_click delivers button 3 to the window', async () => {
    const p = requireProbe()
    const events = await eventsAfter(async () => {
      const response = await client.call('right_click', { coordinate: p.point })
      expect(!response.isError, response.text)
    })
    const press = events.filter(e => e.type === 'ButtonPress')
    const release = events.filter(e => e.type === 'ButtonRelease')
    expect(press.length === 1, `saw ${press.length} presses`)
    expect(press[0].button === 3, `pressed button ${press[0].button}, wanted 3`)
    expect(release.length === 1, `saw ${release.length} releases`)
    return `button ${press[0].button} press+release`
  })

  await check('middle_click delivers button 2 to the window', async () => {
    const p = requireProbe()
    const events = await eventsAfter(async () => {
      const response = await client.call('middle_click', {
        coordinate: p.point,
      })
      expect(!response.isError, response.text)
    })
    const press = events.filter(e => e.type === 'ButtonPress')
    expect(press.length === 1, `saw ${press.length} presses`)
    expect(press[0].button === 2, `pressed button ${press[0].button}, wanted 2`)
    return `button ${press[0].button}`
  })

  await check('double_click delivers two button-1 presses', async () => {
    const p = requireProbe()
    const events = await eventsAfter(async () => {
      const response = await client.call('double_click', {
        coordinate: p.point,
      })
      expect(!response.isError, response.text)
    })
    const press = events.filter(e => e.type === 'ButtonPress')
    expect(press.length === 2, `saw ${press.length} presses, wanted 2`)
    expect(
      press.every(e => e.button === 1),
      `buttons: ${press.map(e => e.button).join(',')}`,
    )
    return `${press.length} presses`
  })

  await check('triple_click delivers three button-1 presses', async () => {
    const p = requireProbe()
    const events = await eventsAfter(async () => {
      const response = await client.call('triple_click', {
        coordinate: p.point,
      })
      expect(!response.isError, response.text)
    })
    const press = events.filter(e => e.type === 'ButtonPress')
    expect(press.length === 3, `saw ${press.length} presses, wanted 3`)
    expect(
      press.every(e => e.button === 1),
      `buttons: ${press.map(e => e.button).join(',')}`,
    )
    return `${press.length} presses`
  })

  await check('left_mouse_down stays held until left_mouse_up', async () => {
    const p = requireProbe()
    const move = await client.call('mouse_move', { coordinate: p.point })
    expect(!move.isError, move.text)

    probe.clear()
    const down = await client.call('left_mouse_down')
    expect(!down.isError, down.text)
    await sleep(300)
    const held = parseXev(probe.read())
    expect(
      held.filter(e => e.type === 'ButtonPress').length === 1,
      'no press reached the window',
    )
    expect(
      held.filter(e => e.type === 'ButtonRelease').length === 0,
      'button was released before left_mouse_up',
    )

    const up = await client.call('left_mouse_up')
    expect(!up.isError, up.text)
    await sleep(250)
    const after = parseXev(probe.read())
    const press = after.filter(e => e.type === 'ButtonPress')[0]
    const release = after.filter(e => e.type === 'ButtonRelease')[0]
    expect(release !== undefined, 'release never reached the window')
    expect(
      release.time >= press.time,
      `release at ${release.time} before press at ${press.time}`,
    )
    return `held ${release.time - press.time}ms`
  })

  await check('hold_key keeps the key down for the requested time', async () => {
    const p = requireProbe()
    const move = await client.call('mouse_move', { coordinate: p.point })
    expect(!move.isError, move.text)
    expect(p.focus(), 'could not focus the event probe window')

    const durationMs = 600
    const events = await eventsAfter(async () => {
      const response = await client.call('hold_key', {
        text: 'shift',
        duration: durationMs / 1000,
      })
      expect(!response.isError, response.text)
    })
    const press = events.filter(e => e.type === 'KeyPress')[0]
    const release = events.filter(e => e.type === 'KeyRelease')[0]
    expect(press !== undefined, 'no key press reached the window')
    expect(release !== undefined, 'key was never released')
    const heldMs = release.time - press.time
    expect(
      heldMs >= durationMs - 150,
      `held for ${heldMs}ms, wanted ~${durationMs}ms — the key was tapped, not held`,
    )
    return `held ${heldMs}ms`
  })

  probe?.stop()

  await check('list_granted_applications reports the grant', async () => {
    const response = await client.call('list_granted_applications')
    expect(!response.isError, response.text)
    expect(
      /xterm|terminal/i.test(response.text),
      response.text.slice(0, 160),
    )
    return response.text.slice(0, 60)
  })

  await check('switch_display rejects an unknown monitor', async () => {
    const response = await client.call('switch_display', {
      display: 'Definitely Not A Monitor 9000',
    })
    expect(response.isError, 'unknown monitor was accepted')
    if (/not available in this session/i.test(response.text)) {
      // The host exposes no display pinning on this platform; the rejection
      // above came from the feature gate, not from name validation.
      throw new Error('display pinning is not available in this session')
    }
    return response.text.slice(0, 80)
  })

  await check('switch_display returns to automatic selection', async () => {
    const response = await client.call('switch_display', { display: 'auto' })
    if (/not available in this session/i.test(response.text)) {
      throw new Error('display pinning is not available in this session')
    }
    expect(!response.isError, response.text)
    return 'auto'
  })

  await check('open_application starts a granted app', async () => {
    const app = process.platform === 'darwin' ? 'Terminal' : 'UXTerm'
    const windowClass = process.platform === 'darwin' ? null : '^UXTerm$'
    const before = windowCount(windowClass)
    if (before === null) {
      throw new Error(
        'no window probe available on this platform — the launch itself is unverified',
      )
    }
    const response = await client.call('open_application', { app })
    expect(!response.isError, response.text)
    let after = before
    for (let i = 0; i < 20 && after <= before; i += 1) {
      await sleep(250)
      after = windowCount(windowClass)
    }
    expect(after > before, `window count stayed at ${before}`)
    // Leave the display as we found it so a second run starts from zero.
    const ids = spawnSync('xdotool', ['search', '--class', windowClass], {
      encoding: 'utf8',
    })
    for (const id of ids.stdout.split('\n').filter(Boolean)) {
      const pid = spawnSync('xdotool', ['getwindowpid', id], {
        encoding: 'utf8',
      })
      const value = Number(pid.stdout.trim())
      if (Number.isInteger(value) && value > 0) {
        try {
          process.kill(value, 'SIGTERM')
        } catch {}
      }
    }
    return `${before} → ${after} UXTerm windows`
  })

  await check('open_application refuses an ungranted app', async () => {
    const response = await client.call('open_application', {
      app: 'com.apple.Safari',
    })
    expect(response.isError, 'ungranted app was opened')
    return 'rejected'
  })
} finally {
  proc.kill()
}

const counts = results.reduce(
  (acc, entry) => {
    acc[entry.status] += 1
    return acc
  },
  { pass: 0, skip: 0, fail: 0 },
)

if (asJson) {
  console.log(JSON.stringify({ platform: process.platform, counts, results }, null, 2))
} else {
  console.log(
    `\n${counts.pass} pass, ${counts.skip} skip, ${counts.fail} fail (${process.platform})`,
  )
}

process.exit(counts.fail === 0 ? 0 : 1)
