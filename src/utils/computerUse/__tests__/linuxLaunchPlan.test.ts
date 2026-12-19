/**
 * `open_application` answered "Opened" for apps that never started: the
 * launcher's exit code was ignored, and the fallback handed `xdg-open` a
 * desktop-entry id where it expects a path. These pin the candidate commands
 * so the path-correct form is always tried before the bare-name one.
 */
import { describe, expect, test } from 'bun:test'
import { buildLaunchPlan, parseDesktopExec } from '../platforms/linux.js'

const entry = (id: string, filePath?: string) => ({ id, filePath })

describe('linux launch plan', () => {
  test('a known entry launches from its .desktop path', () => {
    const plan = buildLaunchPlan(
      'debian-uxterm',
      new Map([['debian-uxterm', entry('debian-uxterm', '/usr/share/applications/debian-uxterm.desktop')]]),
    )
    expect(plan[0]).toEqual([
      'gio',
      'launch',
      '/usr/share/applications/debian-uxterm.desktop',
    ])
    expect(plan).toContainEqual([
      'gtk-launch',
      'debian-uxterm',
    ])
    expect(plan).toContainEqual([
      'xdg-open',
      '/usr/share/applications/debian-uxterm.desktop',
    ])
  })

  test('xdg-open is never handed a bare id when the path is known', () => {
    const plan = buildLaunchPlan(
      'debian-xterm',
      new Map([['debian-xterm', entry('debian-xterm', '/usr/share/applications/debian-xterm.desktop')]]),
    )
    const bareId = plan.find(
      command => command[0] === 'xdg-open' && !command[1].startsWith('/'),
    )
    expect(bareId).toBeUndefined()
  })

  test('the .desktop suffix is stripped for lookup', () => {
    const plan = buildLaunchPlan(
      'debian-xterm.desktop',
      new Map([['debian-xterm', entry('debian-xterm', '/x/debian-xterm.desktop')]]),
    )
    expect(plan[0][0]).toBe('gio')
  })

  test('a known entry falls back to running its Exec program', () => {
    const plan = buildLaunchPlan(
      'debian-uxterm',
      new Map([
        [
          'debian-uxterm',
          {
            id: 'debian-uxterm',
            filePath: '/usr/share/applications/debian-uxterm.desktop',
            exec: 'uxterm -geometry 80x24 %U',
          },
        ],
      ]),
    )
    expect(plan[plan.length - 1]).toEqual(['uxterm', '-geometry', '80x24'])
  })

  test('an entry without a path still gets a launcher', () => {
    const plan = buildLaunchPlan(
      'someapp',
      new Map([['someapp', entry('someapp')]]),
    )
    expect(plan).toEqual([['gtk-launch', 'someapp']])
  })

  test('an unknown name falls back to xdg-open exactly once', () => {
    const plan = buildLaunchPlan('https://example.com', new Map())
    expect(plan).toEqual([['xdg-open', 'https://example.com']])
  })
})

describe('desktop Exec parsing', () => {
  test('strips field codes', () => {
    expect(parseDesktopExec('xterm %U')).toEqual(['xterm'])
    expect(parseDesktopExec('app --flag %f %i %c')).toEqual(['app', '--flag'])
  })

  test('keeps quoted runs together', () => {
    expect(parseDesktopExec('/usr/bin/foo "a b" c')).toEqual([
      '/usr/bin/foo',
      'a b',
      'c',
    ])
  })

  test('handles the env-prefixed form desktop files use', () => {
    expect(parseDesktopExec('env GDK_SCALE=2 app %F')).toEqual([
      'env',
      'GDK_SCALE=2',
      'app',
    ])
  })

  test('returns nothing for an empty Exec', () => {
    expect(parseDesktopExec('   ')).toEqual([])
  })
})
