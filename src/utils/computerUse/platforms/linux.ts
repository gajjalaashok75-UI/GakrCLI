/**
 * Linux platform backend for Computer Use.
 *
 * Uses:
 * - xdotool for mouse/keyboard input
 * - scrot for screenshots (converted to JPEG)
 * - xrandr for display enumeration
 * - wmctrl for window management
 *
 * CRITICAL: All screenshots output JPEG. scrot outputs PNG by default,
 * so we pipe through ImageMagick `convert` to produce JPEG.
 */

import {
  closeSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  bunSpawn,
  bunSpawnSync,
  bunFile,
  commandExistsOnPath,
  isExecutable,
} from '../bunCompat.js'
import {
  clampRect,
  intersectRect,
  rectArea,
  redactionPieces,
  type Rect,
} from '../rects.js'
import { logForDebugging } from '../../debug.js'

import type { Platform } from './index.js'
import type {
  InputPlatform,
  ScreenshotPlatform,
  DisplayPlatform,
  AppsPlatform,
  WindowHandle,
  ScreenshotResult,
  DisplayInfo,
  InstalledApp,
  FrontmostAppInfo,
} from './types.js'

// ---------------------------------------------------------------------------
// Shell helpers
// ---------------------------------------------------------------------------

function run(cmd: string[]): string {
  const result = bunSpawnSync({ cmd, stdout: 'pipe', stderr: 'pipe' })
  return new TextDecoder().decode(result.stdout).trim()
}

/**
 * Like run(), but a failure is an error. xdotool reports a bad keysym as
 * `(symbol) No such key name 'foo'. Ignoring it.` on stderr and still exits
 * 0, so `key: notakey` used to report "Key pressed." while nothing happened.
 */
function runChecked(cmd: string[], what: string): string {
  const result = bunSpawnSync({ cmd, stdout: 'pipe', stderr: 'pipe' })
  const stderr = new TextDecoder().decode(result.stderr).trim()
  if (result.exitCode !== 0 || /No such key name/i.test(stderr)) {
    throw new Error(
      stderr
        ? `${what} failed: ${stderr}`
        : `${what} failed: ${cmd[0]} exited ${result.exitCode}`,
    )
  }
  return new TextDecoder().decode(result.stdout).trim()
}

async function runAsync(cmd: string[]): Promise<string> {
  const proc = bunSpawn(cmd, { stdout: 'pipe', stderr: 'pipe' })
  const out = await new Response(proc.stdout).text()
  await proc.exited
  return out.trim()
}

/**
 * Grace period before a launcher is assumed to have handed off. `gio launch`
 * and `gtk-launch` exit in milliseconds; the Exec fallback IS the application,
 * so it stays alive and must not be waited on.
 */
const LAUNCH_GRACE_MS = 1500

/**
 * Start a launcher and treat a non-zero exit as failure.
 *
 * `open_application` previously used the unchecked runner, so `gtk-launch`
 * exiting 126 ("Permission denied") and `xdg-open debian-uxterm` failing on a
 * non-path both vanished and the tool answered "Opened" for an app that never
 * started. A process still running after the grace period counts as launched —
 * that is the app, not the launcher.
 */
async function launchDetached(cmd: string[], what: string): Promise<void> {
  const proc = bunSpawn(cmd, { stdout: 'pipe', stderr: 'pipe', stdin: 'ignore' })
  // Drain both pipes: a child that fills a 64 KiB pipe buffer would block.
  const stderrText = new Response(proc.stderr)
    .text()
    .catch(() => '')
  const stdoutText = new Response(proc.stdout)
    .text()
    .catch(() => '')

  let timer: ReturnType<typeof setTimeout> | undefined
  const grace = new Promise<'running'>(resolve => {
    timer = setTimeout(() => resolve('running'), LAUNCH_GRACE_MS)
  })
  const outcome = await Promise.race([
    proc.exited.then(code => ({ kind: 'exited' as const, code })),
    grace,
  ])
  if (timer) clearTimeout(timer)

  if (outcome === 'running') {
    try {
      ;(proc as unknown as { unref?: () => void }).unref?.()
    } catch {}
    return
  }
  if (outcome.code !== 0) {
    const detail = (await stderrText).trim() || (await stdoutText).trim()
    throw new Error(
      detail
        ? `${what} failed: ${detail}`
        : `${what} failed: ${cmd[0]} exited ${outcome.code}`,
    )
  }
}

/**
 * Candidate launch commands, best first.
 *
 * `gtk-launch` takes a desktop-entry id and is GNOME-only; `xdg-open` needs a
 * *path* to the .desktop file (passing the id made it look for a file called
 * "debian-uxterm" in the cwd). `gio launch` is the GLib equivalent and is the
 * only one that exists on a minimal X install, so it goes first when the entry
 * has a path.
 */
export function buildLaunchPlan(
  name: string,
  index: ReadonlyMap<
    string,
    { id: string; filePath?: string; exec?: string }
  >,
): string[][] {
  const key = name.toLowerCase().replace(/\.desktop$/, '')
  const entry = index.get(key)
  const plan: string[][] = []
  if (entry?.filePath) plan.push(['gio', 'launch', entry.filePath])
  if (entry) plan.push(['gtk-launch', entry.id])
  if (entry?.filePath) plan.push(['xdg-open', entry.filePath])
  // Launcher-independent last resort: run the program the desktop file names.
  // Minimal images ship neither gio nor gtk-launch, and xdg-open has no
  // association for a .desktop path outside a full desktop session, so
  // without this the tool cannot start an app at all on those systems.
  const argv = entry?.exec ? parseDesktopExec(entry.exec) : []
  if (argv.length > 0) plan.push(argv)
  // Only when the name is not a known entry (a path, a URL, something gio can
  // resolve). Handing xdg-open a bare desktop-entry id is what made the old
  // code fail silently, so a known entry never reaches this branch.
  if (!entry) plan.push(['xdg-open', name])
  return plan
}

/**
 * `Exec=xterm -e foo %U` → `['xterm', '-e', 'foo']`. Field codes (%f, %U, %i,
 * %c, %k) are placeholders the launcher substitutes; passing them through
 * literally would hand the program a bogus argument. Quoted runs are kept
 * together, which is all the Desktop Entry spec allows.
 */
export function parseDesktopExec(exec: string): string[] {
  const argv: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let hasToken = false
  for (const char of exec.trim()) {
    if (quote) {
      if (char === quote) quote = null
      else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      hasToken = true
      continue
    }
    if (/\s/.test(char)) {
      if (hasToken || current) {
        argv.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += char
  }
  if (hasToken || current) argv.push(current)
  return argv.filter(token => !/^%[a-zA-Z]$/.test(token))
}

// ---------------------------------------------------------------------------
// xdotool key name mapping
// ---------------------------------------------------------------------------

const KEY_MAP: Record<string, string> = {
  return: 'Return',
  enter: 'Return',
  tab: 'Tab',
  space: 'space',
  backspace: 'BackSpace',
  delete: 'Delete',
  escape: 'Escape',
  esc: 'Escape',
  left: 'Left',
  up: 'Up',
  right: 'Right',
  down: 'Down',
  home: 'Home',
  end: 'End',
  pageup: 'Prior',
  pagedown: 'Next',
  f1: 'F1',
  f2: 'F2',
  f3: 'F3',
  f4: 'F4',
  f5: 'F5',
  f6: 'F6',
  f7: 'F7',
  f8: 'F8',
  f9: 'F9',
  f10: 'F10',
  f11: 'F11',
  f12: 'F12',
  shift: 'shift',
  lshift: 'shift',
  rshift: 'shift',
  control: 'ctrl',
  ctrl: 'ctrl',
  lcontrol: 'ctrl',
  rcontrol: 'ctrl',
  alt: 'alt',
  option: 'alt',
  lalt: 'alt',
  ralt: 'alt',
  win: 'super',
  meta: 'super',
  command: 'super',
  cmd: 'super',
  super: 'super',
  insert: 'Insert',
  printscreen: 'Print',
  pause: 'Pause',
  numlock: 'Num_Lock',
  capslock: 'Caps_Lock',
  scrolllock: 'Scroll_Lock',
}

const MODIFIER_KEYS = new Set([
  'shift',
  'lshift',
  'rshift',
  'control',
  'ctrl',
  'lcontrol',
  'rcontrol',
  'alt',
  'option',
  'lalt',
  'ralt',
  'win',
  'meta',
  'command',
  'cmd',
  'super',
])

function mapKey(name: string): string {
  return KEY_MAP[name.toLowerCase()] ?? name
}

function mouseButtonNum(button: 'left' | 'right' | 'middle'): string {
  return button === 'left' ? '1' : button === 'right' ? '3' : '2'
}

/**
 * Press-to-release gap for `xdotool click`. xdotool defaults to 100 ms, which
 * is ~10x what toolkits need to see a click and dominated click latency
 * (measured: 106 ms per click, 500 ms for a five-notch scroll).
 */
const CLICK_DELAY_MS = '12'

/**
 * Every backend here drives X11: `xdotool`, `scrot`, `xrandr`, `xprop`,
 * `xwininfo`, `wmctrl`, `xclip`. On a Wayland session without XWayland there
 * is no DISPLAY and those tools fail — but the input helpers ignore exit
 * codes, so a click or a keystroke "succeeded" while nothing happened. Say
 * what is actually wrong instead.
 */
function assertDisplayServer(): void {
  if (process.env.DISPLAY) return
  const wayland = process.env.WAYLAND_DISPLAY
  throw new Error(
    wayland
      ? `Computer use on Linux drives X11, and this session is Wayland (WAYLAND_DISPLAY=${wayland}, DISPLAY unset). Run GakrCLI from an X11 session, or enable XWayland so DISPLAY is set.`
      : 'Computer use on Linux needs an X11 display, and DISPLAY is not set. Set DISPLAY (for example DISPLAY=:0) before starting GakrCLI.',
  )
}

// ---------------------------------------------------------------------------
// Input — xdotool
// ---------------------------------------------------------------------------

/**
 * Move the pointer and wait (bounded) for the X server to apply it.
 *
 * `xdotool mousemove --sync` is not usable here: when the pointer is already
 * at the target — or on a display that never emits a motion event, e.g. Xvfb —
 * no MotionNotify arrives and xdotool sleeps out its internal 15s timeout.
 * Every click on the current position paid that 15s. Poll instead, so the
 * common "already there" case costs one `getmouselocation`.
 */
async function movePointer(x: number, y: number): Promise<void> {
  const targetX = Math.round(x)
  const targetY = Math.round(y)
  const cur = await input.mouseLocation()
  if (cur.x === targetX && cur.y === targetY) return

  run(['xdotool', 'mousemove', String(targetX), String(targetY)])
  const now = await input.mouseLocation()
  if (now.x !== targetX || now.y !== targetY) {
    logForDebugging(
      `[computer-use] pointer at ${now.x},${now.y} after moving to ${targetX},${targetY}`,
    )
  }
}

const input: InputPlatform = {
  async moveMouse(x, y) {
    assertDisplayServer()
    await movePointer(x, y)
  },

  async click(x, y, button) {
    assertDisplayServer()
    await movePointer(x, y)
    run(['xdotool', 'click', '--delay', CLICK_DELAY_MS, mouseButtonNum(button)])
  },

  async typeText(text) {
    assertDisplayServer()
    ensureInputFocus()
    run(['xdotool', 'type', '--delay', '12', text])
  },

  async key(name, action) {
    assertDisplayServer()
    ensureInputFocus()
    const mapped = mapKey(name)
    runChecked(
      ['xdotool', action === 'press' ? 'keydown' : 'keyup', mapped],
      `key "${name}"`,
    )
  },

  async keys(parts) {
    assertDisplayServer()
    ensureInputFocus()
    const modifiers: string[] = []
    let finalKey: string | null = null

    for (const part of parts) {
      if (MODIFIER_KEYS.has(part.toLowerCase())) {
        modifiers.push(mapKey(part))
      } else {
        finalKey = part
      }
    }
    if (!finalKey) return

    const combo = [...modifiers, mapKey(finalKey)].join('+')
    runChecked(['xdotool', 'key', combo], `key "${combo}"`)
  },

  async scroll(amount, direction) {
    assertDisplayServer()
    if (direction === 'vertical') {
      const btn = amount >= 0 ? '5' : '4'
      const repeats = Math.abs(Math.round(amount))
      if (repeats > 0)
        run([
          'xdotool',
          'click',
          '--repeat',
          String(repeats),
          '--delay',
          CLICK_DELAY_MS,
          btn,
        ])
    } else {
      const btn = amount >= 0 ? '7' : '6'
      const repeats = Math.abs(Math.round(amount))
      if (repeats > 0)
        run([
          'xdotool',
          'click',
          '--repeat',
          String(repeats),
          '--delay',
          CLICK_DELAY_MS,
          btn,
        ])
    }
  },

  async mouseDown(button) {
    assertDisplayServer()
    run(['xdotool', 'mousedown', mouseButtonNum(button)])
  },

  async mouseUp(button) {
    assertDisplayServer()
    run(['xdotool', 'mouseup', mouseButtonNum(button)])
  },

  async mouseLocation() {
    assertDisplayServer()
    const out = run(['xdotool', 'getmouselocation'])
    const xMatch = out.match(/x:(\d+)/)
    const yMatch = out.match(/y:(\d+)/)
    return {
      x: xMatch ? Number(xMatch[1]) : 0,
      y: yMatch ? Number(yMatch[1]) : 0,
    }
  },

  // No window-bound input on Linux
}

// ---------------------------------------------------------------------------
// Screenshot — scrot → JPEG conversion
// ---------------------------------------------------------------------------

/** Run a command and throw with its stderr when it fails. */
async function runStrict(cmd: string[]): Promise<void> {
  const proc = bunSpawn(cmd, { stdout: 'pipe', stderr: 'pipe' })
  const [stderr, code] = await Promise.all([
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) {
    const detail = stderr.trim() || `exit code ${code}`
    throw new Error(`${cmd[0]} failed: ${detail}`)
  }
}

/**
 * Real pixel dimensions, read from the PNG IHDR chunk.
 *
 * The caller used to report `display.getSize()`'s guess instead, so a
 * misparsed `xrandr` (or a multi-monitor capture) handed the model a
 * coordinate space that did not match the image it was looking at.
 */
function pngSize(path: string): { width: number; height: number } {
  const header = Buffer.alloc(24)
  let fd: number | undefined
  try {
    fd = openSync(path, 'r')
    readSync(fd, header, 0, 24, 0)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
  const isPng =
    header.subarray(0, 8).toString('hex') === '89504e470d0a1a0a' &&
    header.subarray(12, 16).toString('ascii') === 'IHDR'
  if (!isPng) throw new Error(`captured image is not a PNG: ${path}`)
  const width = header.readUInt32BE(16)
  const height = header.readUInt32BE(20)
  if (width === 0 || height === 0) {
    throw new Error(`captured image has no pixels: ${path}`)
  }
  return { width, height }
}

/** Private temp dir so two sessions cannot clobber or symlink-swap the file. */
function tempShotDir(): string {
  return mkdtempSync(join(tmpdir(), 'gakr-cu-'))
}

/**
 * Encode the captured PNG to JPEG, painting `redact.regions` black in the same
 * ImageMagick pass. Masking and encoding used to be two `convert` runs (~30 ms
 * each); one pass produces the identical image.
 */
async function pngToJpegBase64(
  pngPath: string,
  jpgPath: string,
  size: { width: number; height: number },
  redact?: { regions: Rect[]; apps: string[] },
): Promise<ScreenshotResult> {
  const regions = redact?.regions ?? []
  if (commandExistsOnPath('convert')) {
    const draws = regions.flatMap(r => [
      '-draw',
      `rectangle ${r.x},${r.y} ${r.x + r.width - 1},${r.y + r.height - 1}`,
    ])
    const args = ['convert', pngPath]
    if (draws.length > 0) args.push('-fill', 'black', ...draws)
    args.push('-quality', '75', jpgPath)
    await runStrict(args)
    const buffer = await bunFile(jpgPath).arrayBuffer()
    return {
      base64: Buffer.from(buffer).toString('base64'),
      width: size.width,
      height: size.height,
    }
  }

  if (regions.length > 0) {
    // ffmpeg cannot mask; returning the frame unmasked would leak the apps the
    // user did not grant.
    throw new Error(
      'Screen capture needs ImageMagick `convert` to black out ' +
        `${redact?.apps.join(', ') || 'non-granted windows'} — install it with ` +
        '`apt-get install imagemagick`, or grant the app and retry.',
    )
  }
  if (commandExistsOnPath('ffmpeg')) {
    await runStrict(['ffmpeg', '-y', '-i', pngPath, '-q:v', '5', jpgPath])
    const buffer = await bunFile(jpgPath).arrayBuffer()
    return {
      base64: Buffer.from(buffer).toString('base64'),
      width: size.width,
      height: size.height,
    }
  }

  // No encoder: hand back the PNG and let the tool layer's mime sniffing cope.
  const buffer = await bunFile(pngPath).arrayBuffer()
  return {
    base64: Buffer.from(buffer).toString('base64'),
    width: size.width,
    height: size.height,
  }
}

function requireCaptureTool(): void {
  if (!commandExistsOnPath('scrot')) {
    throw new Error(
      'Screen capture needs scrot on Linux. Install it with ' +
        '`apt-get install scrot` (or the equivalent for your distribution), ' +
        'then retry.',
    )
  }
}

/**
 * Windows smaller than this are dropped from redaction: panels, tooltips and
 * zero-area helper windows would otherwise turn the screen into confetti.
 */
const MIN_REDACT_AREA = 1024

/** One scrot capture into `dir`, plus the size read from the PNG header. */
async function capturePng(
  dir: string,
  region?: { x: number; y: number; w: number; h: number },
): Promise<{ pngPath: string; size: { width: number; height: number } }> {
  assertDisplayServer()
  requireCaptureTool()
  const pngPath = join(dir, 'shot.png')
  const args = region
    ? ['scrot', '-a', `${region.x},${region.y},${region.w},${region.h}`, '-o', pngPath]
    : ['scrot', '-o', pngPath]
  await runStrict(args)
  return { pngPath, size: pngSize(pngPath) }
}

/**
 * Regions to black out so the image contains only granted apps.
 *
 * Walks windows front to back, tracking granted windows seen so far: an
 * ungranted window is redacted minus the part a granted window covers in front
 * of it. A granted window *behind* an ungranted one gives no protection, which
 * is the point — that is exactly the "bank tab behind the editor" case.
 */
function redactionPlan(
  allowedBundleIds: string[],
  screen: { width: number; height: number },
): { regions: Rect[]; apps: string[] } {
  const allowed = new Set(allowedBundleIds)
  const bounds: Rect = { x: 0, y: 0, width: screen.width, height: screen.height }

  const windows = listTopLevelWindows().map(w => {
    const identity = resolveWindowIdentity(w.id)
    return {
      rect: clampRect(w, bounds),
      granted: identity !== null && allowed.has(identity.id),
      name: identity?.appName ?? 'unknown window',
    }
  })

  const apps = new Set<string>()
  const regions: Rect[] = []
  const grantedAbove: Rect[] = []

  for (const win of windows) {
    if (!win.rect) continue
    if (win.granted) {
      grantedAbove.push(win.rect)
      continue
    }
    if (rectArea(win.rect) < MIN_REDACT_AREA) continue
    const pieces = redactionPieces(win.rect, grantedAbove)
    if (pieces.length === 0) continue
    regions.push(...pieces)
    apps.add(win.name)
  }

  return { regions, apps: [...apps] }
}

const screenshot: ScreenshotPlatform = {
  async captureScreen(displayId) {
    const dir = tempShotDir()
    try {
      const { pngPath, size } = await capturePng(dir)
      return await pngToJpegBase64(pngPath, join(dir, 'shot.jpg'), size)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },

  async captureRegion(x, y, w, h) {
    const dir = tempShotDir()
    try {
      const { pngPath, size } = await capturePng(dir, { x, y, w, h })
      return await pngToJpegBase64(pngPath, join(dir, 'shot.jpg'), size)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },

  /**
   * Full-screen capture with every window from a non-granted app painted
   * black. X11 gives no per-app capture filter, so the screen is captured and
   * the ungranted windows are masked in place — the image keeps full-screen
   * coordinates, which is what scaleCoord expects.
   */
  async captureScreenScoped(allowedBundleIds, displayId) {
    const dir = tempShotDir()
    try {
      const { pngPath, size } = await capturePng(dir)
      const plan = redactionPlan(allowedBundleIds, size)
      const shot = await pngToJpegBase64(
        pngPath,
        join(dir, 'shot.jpg'),
        size,
        plan,
      )
      return { ...shot, redactedApps: plan.apps }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },

  async captureRegionScoped(allowedBundleIds, x, y, w, h) {
    const dir = tempShotDir()
    try {
      const { pngPath, size } = await capturePng(dir, { x, y, w, h })
      const screen = platform.display.getSize()
      const captured: Rect = { x, y, width: w, height: h }
      const plan = redactionPlan(allowedBundleIds, screen)
      // Redaction rects are in screen space; the crop starts at (x, y).
      const shifted: Rect[] = []
      for (const region of plan.regions) {
        const overlap = intersectRect(region, captured)
        if (!overlap) continue
        shifted.push({ ...overlap, x: overlap.x - x, y: overlap.y - y })
      }
      const shot = await pngToJpegBase64(pngPath, join(dir, 'shot.jpg'), size, {
        regions: shifted,
        apps: plan.apps,
      })
      return { ...shot, redactedApps: shifted.length > 0 ? plan.apps : [] }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },

  async captureWindow(hwnd) {
    if (!commandExistsOnPath('import')) return null
    const dir = tempShotDir()
    try {
      const jpgPath = join(dir, 'shot.jpg')
      await runAsync(['import', '-window', hwnd, '-quality', '75', jpgPath])

      const geom = run(['xdotool', 'getwindowgeometry', '--shell', hwnd])
      const width = Number(geom.match(/WIDTH=(\d+)/)?.[1] ?? 0)
      const height = Number(geom.match(/HEIGHT=(\d+)/)?.[1] ?? 0)

      const buffer = await bunFile(jpgPath).arrayBuffer()
      return { base64: Buffer.from(buffer).toString('base64'), width, height }
    } catch {
      return null
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
}

// ---------------------------------------------------------------------------
// Display — xrandr
// ---------------------------------------------------------------------------

const display: DisplayPlatform = {
  listAll(): DisplayInfo[] {
    try {
      const raw = run(['xrandr', '--query'])
      const displays: DisplayInfo[] = []
      let idx = 0

      const regex = /^\S+\s+connected\s+(?:primary\s+)?(\d+)x(\d+)\+\d+\+\d+/gm
      let match: RegExpExecArray | null
      while ((match = regex.exec(raw)) !== null) {
        displays.push({
          width: Number(match[1]),
          height: Number(match[2]),
          scaleFactor: 1,
          displayId: idx++,
        })
      }

      if (displays.length === 0) {
        return [{ width: 1920, height: 1080, scaleFactor: 1, displayId: 0 }]
      }
      return displays
    } catch {
      return [{ width: 1920, height: 1080, scaleFactor: 1, displayId: 0 }]
    }
  },

  /**
   * Size of the X screen, not of one output.
   *
   * `scrot` captures the whole X screen, so this is the only size that matches
   * the returned image. `xrandr` is per-output: on a multi-monitor desktop it
   * reported one monitor while the image held all of them, and a 1920x1080
   * guess was used when `xrandr` was missing — both skew every click through
   * `scaleCoord`. `xdotool getdisplaygeometry` reports the screen itself.
   */
  getSize(displayId): DisplayInfo {
    const screen = run(['xdotool', 'getdisplaygeometry'])
    const match = screen.match(/^(\d+)\s+(\d+)$/m)
    if (match) {
      return {
        width: Number(match[1]),
        height: Number(match[2]),
        scaleFactor: 1,
        displayId: displayId ?? 0,
      }
    }

    const all = this.listAll()
    if (displayId !== undefined) {
      const found = all.find(d => d.displayId === displayId)
      if (found) return found
    }
    return all[0] ?? { width: 1920, height: 1080, scaleFactor: 1, displayId: 0 }
  },
}

// ---------------------------------------------------------------------------
// Apps — wmctrl + ps + .desktop files
// ---------------------------------------------------------------------------

const apps: AppsPlatform = {
  listRunning(): WindowHandle[] {
    try {
      if (commandExistsOnPath('wmctrl')) {
        const raw = run(['wmctrl', '-l', '-p'])
        const handles: WindowHandle[] = []
        for (const line of raw.split('\n').filter(Boolean)) {
          const parts = line.split(/\s+/)
          const windowId = parts[0]
          const pid = Number(parts[2])
          if (!pid) continue

          // Title is everything after the 4th field (hostname)
          const title = parts.slice(4).join(' ')

          let exePath = ''
          try {
            exePath = run(['readlink', '-f', `/proc/${pid}/exe`])
          } catch {}

          handles.push({
            id: windowId ?? '',
            pid,
            title,
            exePath: exePath || undefined,
          })
        }

        // Deduplicate by id
        const seen = new Set<string>()
        return handles
          .filter(h => {
            if (seen.has(h.id)) return false
            seen.add(h.id)
            return true
          })
          .slice(0, 50)
      }

      // Fallback: xdotool search
      const raw = run(['xdotool', 'search', '--name', ''])
      const handles: WindowHandle[] = []
      for (const windowId of raw.split('\n').filter(Boolean).slice(0, 50)) {
        const title = run(['xdotool', 'getwindowname', windowId])
        let pid = 0
        try {
          pid = Number(run(['xdotool', 'getwindowpid', windowId]))
        } catch {}
        if (title) {
          handles.push({ id: windowId, pid, title })
        }
      }
      return handles
    } catch {
      return []
    }
  },

  async listInstalled(): Promise<InstalledApp[]> {
    try {
      const result: InstalledApp[] = []
      // Re-scan so a newly installed app shows up without waiting for the TTL.
      for (const entry of getDesktopIndex(true).byId.values()) {
        const exec = entry.exec ? parseDesktopExec(entry.exec) : []
        result.push({
          id: entry.id,
          displayName: entry.displayName,
          path: exec[0] ?? '',
        })
      }

      // Apps without a .desktop entry (xmessage, a dev server's window, most
      // CLI tools) were impossible to grant: the id never appeared in
      // listInstalled, so request_access answered "not installed". Fold in the
      // running windows so any app on screen can be granted by the same id
      // resolveWindowIdentity() reports for it.
      const seen = new Set(result.map(app => app.id))
      for (const window of listTopLevelWindows()) {
        const identity = resolveWindowIdentity(window.id)
        if (!identity || seen.has(identity.id)) continue
        seen.add(identity.id)
        result.push({
          id: identity.id,
          displayName: identity.appName,
          path: identity.id.startsWith('/') ? identity.id : '',
        })
      }

      return result.slice(0, 200)
    } catch {
      return []
    }
  },

  async open(name) {
    const plan = buildLaunchPlan(name, getDesktopIndex().byId)
    const failures: string[] = []
    for (const command of plan) {
      // An Exec line may name the program by absolute path, which the PATH
      // lookup below cannot resolve.
              const available = command[0].includes('/')
          ? isExecutable(command[0])
          : commandExistsOnPath(command[0])
      if (!available) {
        failures.push(`${command[0]}: not installed`)
        continue
      }
      try {
        await launchDetached(command, `launch ${name}`)
        return
      } catch (err) {
        failures.push(err instanceof Error ? err.message : String(err))
      }
    }
    throw new Error(
      `Could not launch "${name}". ${failures.join('; ') || 'no launcher available'}`,
    )
  },

  /**
   * Identity has to match `listInstalled()`: grants are keyed by desktop-entry
   * id (`debian-xterm`), so returning the exe path here (`/usr/bin/xterm`)
   * made every allowlist lookup miss and every gated input fail.
   */
  getFrontmostApp(): FrontmostAppInfo | null {
    const windowId = activeWindowId() || windowUnderPointer()
    return windowId ? resolveWindowIdentity(windowId) : null
  },

  findWindowByTitle(title): WindowHandle | null {
    try {
      // xdotool search by name
      const raw = run(['xdotool', 'search', '--name', title])
      const windowId = raw.split('\n')[0]
      if (!windowId) return null

      const windowTitle = run(['xdotool', 'getwindowname', windowId])
      let pid = 0
      try {
        pid = Number(run(['xdotool', 'getwindowpid', windowId]))
      } catch {}

      return { id: windowId, pid, title: windowTitle }
    } catch {
      return null
    }
  },
}

// ---------------------------------------------------------------------------
// Desktop-entry index — running window → installed-app identity
// ---------------------------------------------------------------------------

const DESKTOP_ENTRY_DIRS = [
  '/usr/share/applications',
  '/usr/local/share/applications',
  `${process.env.HOME}/.local/share/applications`,
]

const EXE_INDEX_TTL_MS = 60_000

type DesktopEntry = {
  id: string
  displayName: string
  /** Absolute path of the .desktop file, when the entry came from disk. */
  filePath?: string
  /** Raw `Exec=` value, used as the launcher-independent fallback. */
  exec?: string
}

type DesktopIndex = {
  builtAt: number
  byExecBasename: Map<string, DesktopEntry>
  byWmClass: Map<string, DesktopEntry>
  byId: Map<string, DesktopEntry>
}

let desktopIndexCache: DesktopIndex | undefined

function basename(path: string): string {
  return path.split('/').pop()?.toLowerCase() ?? ''
}

/** `Exec=` → basename of the binary, without resolving it on disk. */
function execBasename(exec: string): string {
  const first = exec.trim().split(/\s+/)[0]?.replace(/^["']|["']$/g, '')
  return first ? basename(first) : ''
}

/**
 * Index the installed desktop entries so a running window can be matched
 * against the ids `listInstalled()` hands out for grants.
 *
 * One `grep` over every desktop file rather than a `cat` per file: this runs on
 * the frontmost-app path (once per input action, TTL-cached) and a few hundred
 * process spawns would be a visible stall on the first action of a turn.
 */
function getDesktopIndex(force = false): DesktopIndex {
  const now = Date.now()
  if (
    !force &&
    desktopIndexCache &&
    now - desktopIndexCache.builtAt < EXE_INDEX_TTL_MS
  ) {
    return desktopIndexCache
  }

  const byExecBasename = new Map<string, DesktopEntry>()
  const byWmClass = new Map<string, DesktopEntry>()
  const byId = new Map<string, DesktopEntry>()

  const files = DESKTOP_ENTRY_DIRS.flatMap(dir => {
    try {
      return run(['find', dir, '-maxdepth', '1', '-name', '*.desktop'])
        .split('\n')
        .filter(Boolean)
    } catch {
      return []
    }
  })

  if (files.length > 0) {
    // `grep -H` prefixes each match with its path, so one spawn yields every
    // field of every entry. Non-zero exit (no matches in a file) is expected.
    const out = run([
      'grep',
      '-H',
      '-E',
      '^(Name|Exec|StartupWMClass|NoDisplay)=',
      ...files,
    ])
    const fields = new Map<string, Record<string, string>>()
    for (const line of out.split('\n')) {
      const match = line.match(/^(.+?\.desktop):(Name|Exec|StartupWMClass|NoDisplay)=(.*)$/)
      if (!match) continue
      const [, path, key, value] = match
      if (!path || !key || value === undefined) continue
      const entry = fields.get(path) ?? {}
      entry[key] = value
      fields.set(path, entry)
    }

    for (const [path, f] of fields) {
      if (f.NoDisplay === 'true' || !f.Name) continue
      const id = path.split('/').pop()?.replace('.desktop', '') ?? ''
      if (!id) continue
      const entry: DesktopEntry = {
        id,
        displayName: f.Name,
        filePath: path,
        exec: f.Exec,
      }
      if (!byId.has(id.toLowerCase())) byId.set(id.toLowerCase(), entry)
      const exec = f.Exec ? execBasename(f.Exec) : ''
      if (exec && !byExecBasename.has(exec)) byExecBasename.set(exec, entry)
      const wmClass = f.StartupWMClass?.toLowerCase()
      if (wmClass && !byWmClass.has(wmClass)) byWmClass.set(wmClass, entry)
    }
  }

  desktopIndexCache = { builtAt: now, byExecBasename, byWmClass, byId }
  return desktopIndexCache
}

export type TopLevelWindow = {
  id: string
  x: number
  y: number
  width: number
  height: number
}

/**
 * Mapped top-level windows, topmost first (xwininfo prints root children in
 * stacking order, front to back — verified against overlapping windows).
 *
 * Depth-0 children of root only: children have no `_NET_WM_PID` and usually no
 * `WM_CLASS`, so anything deeper leaves the identity unresolved. Both the
 * pointer fallback and screenshot redaction need this same list.
 */
function listTopLevelWindows(): TopLevelWindow[] {
  const tree = run(['xwininfo', '-root', '-tree'])
  const windows: TopLevelWindow[] = []
  for (const line of tree.split('\n')) {
    // `     0x600020 "xmessage": ("xmessage" "Xmessage")  300x100+600+400  +600+400`
    const match = line.match(
      /^ {5}(0x[0-9a-f]+)\s.*?\s(\d+)x(\d+)\+(-?\d+)\+(-?\d+)\s+\+(-?\d+)\+(-?\d+)\s*$/i,
    )
    if (!match) continue
    const [, id, w, h, , , absX, absY] = match
    if (!id) continue
    const width = Number(w)
    const height = Number(h)
    if (width <= 0 || height <= 0) continue
    windows.push({
      id: String(parseInt(id, 16)),
      x: Number(absX),
      y: Number(absY),
      width,
      height,
    })
  }
  return windows
}

/** `xdotool getactivewindow` — needs a WM (XGetInputFocus → _NET_ACTIVE_WINDOW). */
function activeWindowId(): string {
  return run(['xdotool', 'getactivewindow'])
}

/**
 * Make sure keystrokes have somewhere to land before typing.
 *
 * Without a window manager (Xvfb, kiosk containers, a bare X session) the
 * input focus is PointerRoot — XGetInputFocus reports window 0/1 — and XTEST
 * keystrokes go to the root window and are discarded. `xdotool type` still
 * exits 0, so the tool reported "Typed 12 graphemes" while the app received
 * nothing. Point the focus at the window under the pointer (the one the model
 * just clicked) and the keystrokes arrive.
 */
function ensureInputFocus(): void {
  const focus = run(['xdotool', 'getwindowfocus'])
  if (focus !== '' && focus !== '0' && focus !== '1') return
  const target = windowUnderPointer() || activeWindowId()
  if (target !== '') {
    run(['xdotool', 'windowfocus', '--sync', target])
  }
}

/**
 * Top-level window under the pointer, found by geometry.
 *
 * `xdotool getmouselocation` returns the innermost child window, and
 * `_NET_WM_PID` lives on the top-level one — and may be absent entirely on a
 * WM-less display (Xvfb, kiosk containers), where `getactivewindow` also
 * fails. Walking `xwininfo -root -tree` gives the top-level directly.
 */
function windowUnderPointer(): string {
  const loc = run(['xdotool', 'getmouselocation', '--shell'])
  const px = Number(loc.match(/^X=(\d+)$/m)?.[1] ?? -1)
  const py = Number(loc.match(/^Y=(\d+)$/m)?.[1] ?? -1)
  if (px < 0 || py < 0) return ''

  // Front to back: the first window containing the pointer is the visible one.
  for (const w of listTopLevelWindows()) {
    if (px >= w.x && px < w.x + w.width && py >= w.y && py < w.y + w.height) {
      return w.id
    }
  }
  return ''
}

/** WM_CLASS of a window, e.g. `"xterm", "XTerm"` → `XTerm`. */
function windowClass(windowId: string): string {
  const out = run(['xprop', '-id', windowId, 'WM_CLASS'])
  const values = [...out.matchAll(/"([^"]*)"/g)].map(m => m[1] ?? '')
  // Second value is the class (first is the instance name).
  return values[1] || values[0] || ''
}

/**
 * Window → the same id `listInstalled()` hands out for grants.
 *
 * Grants are keyed by desktop-entry id (`debian-xterm`), so an exe path here
 * would make every allowlist lookup miss. Falls back to the exe path, then
 * WM_CLASS: neither can match a grant, which is the correct outcome — the
 * caller reports the app as not granted instead of failing open.
 */
function resolveWindowIdentity(windowId: string): FrontmostAppInfo | null {
  try {
    const pidStr = run(['xdotool', 'getwindowpid', windowId])
    let exePath = ''
    let comm = ''
    if (pidStr) {
      try {
        exePath = run(['readlink', '-f', `/proc/${pidStr}/exe`])
      } catch {}
      try {
        comm = run(['cat', `/proc/${pidStr}/comm`])
      } catch {}
    }
    const wmClass = windowClass(windowId)

    const index = getDesktopIndex()
    const entry =
      (exePath ? index.byExecBasename.get(basename(exePath)) : undefined) ??
      (wmClass ? index.byWmClass.get(wmClass.toLowerCase()) : undefined) ??
      (comm ? index.byId.get(comm.toLowerCase()) : undefined)

    if (entry) return { id: entry.id, appName: entry.displayName }
    if (exePath || comm) {
      return { id: exePath || `/proc/${pidStr}/exe`, appName: comm || 'unknown' }
    }
    if (wmClass) return { id: wmClass.toLowerCase(), appName: wmClass }
    return null
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const platform: Platform = { input, screenshot, display, apps }
