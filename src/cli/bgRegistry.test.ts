import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import * as backgroundSessionRegistry from './bgRegistry.js'
import {
  _setBackgroundSessionsRootForTesting,
  BackgroundSessionWaitError,
  createBackgroundSession,
  isBackgroundSessionProcessAlive,
  isTerminalBackgroundSession,
  listBackgroundSessions,
  markBackgroundSessionKilled,
  readPinnedBackgroundSessionForWait,
  refreshBackgroundSessionStatuses,
  resolveBackgroundSession,
  resolveBackgroundSessionForWait,
  verifyBackgroundSessionProcessIdentity,
  verifyBackgroundSessionProcessIdentityAsync,
  type BackgroundSession,
} from './bgRegistry.js'

const TEST_PROCESS_MARKER = 'a'.repeat(64)
const OTHER_PROCESS_MARKER = 'b'.repeat(64)
// Keep this test-only constructor available on the pre-marker base so the
// marker-authoritative regression can prove red there. Production identity
// constructs its expected token independently, so token-format drift still
// fails the marked-match tests below.
const backgroundProcessMarkerToken = (marker: string) =>
  `--gakrcli-bg-session-marker=${marker}`

const {
  recordBackgroundSessionNaturalTermination,
  recordBackgroundSessionNaturalTerminationSync,
} = backgroundSessionRegistry

describe('background session registry', () => {
  let configDir: string

  function nameReservationPath(name: string): string {
    const digest = createHash('sha256').update(name).digest('hex')
    return join(configDir, 'bg-sessions', 'names', `${digest}.json`)
  }

  function terminalFactPath(
    id: string,
    kind: 'natural' | 'killed',
  ): string {
    return join(configDir, 'bg-sessions', 'terminal', `${id}.${kind}.json`)
  }

  async function writeTerminalFact(
    id: string,
    kind: 'natural' | 'killed',
    fact: Record<string, unknown>,
  ): Promise<void> {
    await mkdir(join(configDir, 'bg-sessions', 'terminal'), {
      recursive: true,
    })
    await writeFile(
      terminalFactPath(id, kind),
      JSON.stringify({ version: 1, id, ...fact }),
    )
  }

  async function writeNameReservation(
    name: string,
    reservation: {
      id: string
      creatorPid?: number
      createdAt?: string
    },
  ): Promise<void> {
    await mkdir(join(configDir, 'bg-sessions', 'names'), { recursive: true })
    await writeFile(
      nameReservationPath(name),
      JSON.stringify({ name, ...reservation }),
    )
  }

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'gakrcli-bg-registry-'))
    _setBackgroundSessionsRootForTesting(join(configDir, 'bg-sessions'))
  })

  afterEach(async () => {
    _setBackgroundSessionsRootForTesting(undefined)
    await rm(configDir, { force: true, recursive: true })
  })

  it('creates session metadata and log files under the GakrCLI config dir', async () => {
    const session = await createBackgroundSession({
      id: 'bg-test-1',
      name: 'auth-refactor',
      pid: 12345,
      cwd: '/repo',
      command: [
        'gakrcli',
        backgroundProcessMarkerToken(TEST_PROCESS_MARKER),
        '--print',
        'refactor auth',
      ],
      provider: 'openai',
      model: 'gpt-5',
      sessionId: 'conversation-1',
      processMarker: TEST_PROCESS_MARKER,
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    expect(session).toMatchObject({
      id: 'bg-test-1',
      name: 'auth-refactor',
      pid: 12345,
      cwd: '/repo',
      status: 'running',
      provider: 'openai',
      model: 'gpt-5',
      sessionId: 'conversation-1',
      processMarker: TEST_PROCESS_MARKER,
      startedAt: '2026-06-15T08:00:00.000Z',
      updatedAt: '2026-06-15T08:00:00.000Z',
      command: [
        'gakrcli',
        backgroundProcessMarkerToken(TEST_PROCESS_MARKER),
        '--print',
        'refactor auth',
      ],
    })
    expect(session.stdoutLogPath).toBe(
      join(configDir, 'bg-sessions', 'logs', 'bg-test-1.out.log'),
    )
    expect(session.stderrLogPath).toBe(
      join(configDir, 'bg-sessions', 'logs', 'bg-test-1.err.log'),
    )

    const sessions = await listBackgroundSessions()
    expect(sessions.map(s => s.id)).toEqual(['bg-test-1'])
    expect(sessions[0]?.processMarker).toBe(TEST_PROCESS_MARKER)
  })

  it('loads legacy session metadata without a process marker', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-legacy.json'),
      JSON.stringify({
        id: 'bg-legacy',
        pid: 123,
        cwd: '/repo',
        status: 'running',
        sessionId: 'conversation-legacy',
        startedAt: '2026-06-15T08:00:00.000Z',
        updatedAt: '2026-06-15T08:00:00.000Z',
        command: ['gakrcli', '--print', 'work'],
        stdoutLogPath: '/tmp/stdout.log',
        stderrLogPath: '/tmp/stderr.log',
      }),
    )

    const [session] = await listBackgroundSessions()
    expect(session?.id).toBe('bg-legacy')
    expect(session?.processMarker).toBeUndefined()
  })

  it('rejects malformed process markers on creation', async () => {
    await expect(
      createBackgroundSession({
        id: 'bg-invalid-marker',
        pid: 123,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'work'],
        sessionId: 'conversation-invalid-marker',
        processMarker: 'not-valid',
      }),
    ).rejects.toThrow('Invalid background process marker')

    expect(await listBackgroundSessions()).toEqual([])
  })

  it('ignores metadata containing malformed process markers', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    const invalidMarkers = [
      '',
      'a'.repeat(63),
      'a'.repeat(65),
      'A'.repeat(64),
      `${'a'.repeat(63)} `,
      `${'a'.repeat(63)}/`,
      `${'a'.repeat(63)};`,
      `${'a'.repeat(63)}\u0000`,
    ]

    await Promise.all(
      invalidMarkers.map(async (processMarker, index) => {
        const id = `bg-invalid-marker-${index}`
        await writeFile(
          join(configDir, 'bg-sessions', 'sessions', `${id}.json`),
          JSON.stringify({
            id,
            pid: 123 + index,
            cwd: '/repo',
            status: 'running',
            sessionId: `conversation-${index}`,
            processMarker,
            startedAt: '2026-06-15T08:00:00.000Z',
            updatedAt: '2026-06-15T08:00:00.000Z',
            command: ['gakrcli', '--print', 'work'],
            stdoutLogPath: '/tmp/stdout.log',
            stderrLogPath: '/tmp/stderr.log',
          }),
        )
      }),
    )

    expect(await listBackgroundSessions()).toEqual([])
  })

  it('resolves exact live names before session id prefixes', async () => {
    await createBackgroundSession({
      id: 'bg-abcdef',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-1',
    })
    await createBackgroundSession({
      id: 'bg-named',
      name: 'bg-abc',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'named'],
      sessionId: 'conversation-2',
    })

    expect((await resolveBackgroundSession('bg-abc')).id).toBe('bg-named')
  })

  it('resolves exact session ids before exact session names', async () => {
    await createBackgroundSession({
      id: 'bg-target',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'id'],
      sessionId: 'conversation-id',
    })
    await createBackgroundSession({
      id: 'bg-named',
      name: 'bg-target',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'named'],
      sessionId: 'conversation-name',
    })

    expect((await resolveBackgroundSession('bg-target')).id).toBe('bg-target')
  })

  it('resolves unique session id prefixes when no exact name matches', async () => {
    await createBackgroundSession({
      id: 'bg-abcdef',
      name: 'named-session',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-1',
    })

    expect((await resolveBackgroundSession('bg-abcdef')).id).toBe('bg-abcdef')
    expect((await resolveBackgroundSession('bg-abc')).id).toBe('bg-abcdef')
    expect((await resolveBackgroundSession('named-session')).id).toBe(
      'bg-abcdef',
    )
  })

  it('rejects ambiguous session id prefixes', async () => {
    await createBackgroundSession({
      id: 'bg-prefix-one',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'one'],
      sessionId: 'conversation-1',
    })
    await createBackgroundSession({
      id: 'bg-prefix-two',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'two'],
      sessionId: 'conversation-2',
    })

    await expect(resolveBackgroundSession('bg-prefix')).rejects.toThrow(
      'ambiguous',
    )
  })

  it('preserves missing session target errors', async () => {
    await expect(resolveBackgroundSession('missing')).rejects.toThrow(
      'No background session found',
    )
  })

  it('resolves unique terminal session names', async () => {
    await createBackgroundSession({
      id: 'bg-old',
      name: 'old-name',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'old'],
      sessionId: 'conversation-old',
    })
    await markBackgroundSessionKilled('bg-old')

    expect((await resolveBackgroundSession('old-name')).id).toBe('bg-old')
  })

  it('rejects duplicate terminal session names as ambiguous', async () => {
    await createBackgroundSession({
      id: 'bg-old-one',
      name: 'old-shared',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'old-one'],
      sessionId: 'conversation-old-one',
    })
    await markBackgroundSessionKilled('bg-old-one')
    await createBackgroundSession({
      id: 'bg-old-two',
      name: 'old-shared',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'old-two'],
      sessionId: 'conversation-old-two',
    })
    await markBackgroundSessionKilled('bg-old-two')

    await expect(resolveBackgroundSession('old-shared')).rejects.toThrow(
      'Background session name "old-shared" is ambiguous',
    )
  })

  it('rejects duplicate live names before considering id prefixes', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    const base = {
      cwd: '/repo',
      status: 'running',
      startedAt: '2026-06-15T08:00:00.000Z',
      updatedAt: '2026-06-15T08:00:00.000Z',
      command: ['gakrcli', '--print', 'work'],
      stdoutLogPath: '/tmp/stdout.log',
      stderrLogPath: '/tmp/stderr.log',
    }
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-live-one.json'),
      JSON.stringify({
        ...base,
        id: 'bg-live-one',
        name: 'bg-abc',
        pid: 111,
        sessionId: 'conversation-live-one',
      }),
    )
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-live-two.json'),
      JSON.stringify({
        ...base,
        id: 'bg-live-two',
        name: 'bg-abc',
        pid: 222,
        sessionId: 'conversation-live-two',
      }),
    )
    await createBackgroundSession({
      id: 'bg-abcdef',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'prefix'],
      sessionId: 'conversation-prefix',
    })

    await expect(resolveBackgroundSession('bg-abc')).rejects.toThrow(
      'Background session name "bg-abc" is ambiguous',
    )
  })

  it('rejects duplicate names and reports ambiguous names', async () => {
    await createBackgroundSession({
      id: 'bg-one',
      name: 'shared',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'one'],
      sessionId: 'conversation-1',
    })

    await expect(
      createBackgroundSession({
        id: 'bg-two',
        name: 'shared',
        pid: 222,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'two'],
        sessionId: 'conversation-2',
      }),
    ).rejects.toThrow('already exists')
  })

  it('rejects concurrent duplicate live names atomically', async () => {
    const attempts = await Promise.allSettled([
      createBackgroundSession({
        id: 'bg-race-one',
        name: 'shared-race',
        pid: 111,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'one'],
        sessionId: 'conversation-1',
      }),
      createBackgroundSession({
        id: 'bg-race-two',
        name: 'shared-race',
        pid: 222,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'two'],
        sessionId: 'conversation-2',
      }),
    ])
    const fulfilled = attempts.filter(result => result.status === 'fulfilled')
    const rejected = attempts.find(result => result.status === 'rejected')

    expect(fulfilled).toHaveLength(1)
    expect(rejected?.status).toBe('rejected')
    if (!rejected || rejected.status !== 'rejected') {
      throw new Error('Expected one duplicate-name registration to fail')
    }
    expect(String(rejected.reason?.message ?? rejected.reason)).toContain(
      'already exists',
    )
    expect(
      (await listBackgroundSessions()).filter(
        session => session.name === 'shared-race',
      ),
    ).toHaveLength(1)
  })

  it('does not steal an in-flight name reservation from a live creator', async () => {
    await writeNameReservation('in-flight', {
      id: 'bg-in-flight',
      creatorPid: process.pid,
      createdAt: '2026-06-15T08:00:00.000Z',
    })

    await expect(
      createBackgroundSession({
        id: 'bg-contender',
        name: 'in-flight',
        pid: 222,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'contender'],
        sessionId: 'conversation-contender',
      }),
    ).rejects.toThrow('already exists')
    expect(await listBackgroundSessions()).toEqual([])
  })

  it('recovers orphaned name reservations whose owner metadata is missing', async () => {
    await writeNameReservation('orphaned', {
      id: 'bg-missing-owner',
      creatorPid: Number.MAX_SAFE_INTEGER,
      createdAt: '2026-06-15T08:00:00.000Z',
    })

    const session = await createBackgroundSession({
      id: 'bg-recovered',
      name: 'orphaned',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'recovered'],
      sessionId: 'conversation-recovered',
    })

    expect(session.name).toBe('orphaned')
    expect((await listBackgroundSessions()).map(s => s.id)).toEqual([
      'bg-recovered',
    ])
  })

  it('recovers name reservations owned by terminal sessions', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-terminal-owner.json'),
      JSON.stringify({
        id: 'bg-terminal-owner',
        name: 'terminal-name',
        pid: 111,
        cwd: '/repo',
        status: 'killed',
        sessionId: 'conversation-terminal',
        startedAt: '2026-06-15T08:00:00.000Z',
        updatedAt: '2026-06-15T08:05:00.000Z',
        command: ['gakrcli', '--print', 'old'],
        stdoutLogPath: '/tmp/old-out.log',
        stderrLogPath: '/tmp/old-err.log',
      }),
    )
    await writeNameReservation('terminal-name', {
      id: 'bg-terminal-owner',
      creatorPid: process.pid,
      createdAt: '2026-06-15T08:00:00.000Z',
    })

    const session = await createBackgroundSession({
      id: 'bg-new-owner',
      name: 'terminal-name',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'new'],
      sessionId: 'conversation-new',
    })

    expect(session.name).toBe('terminal-name')
    expect((await resolveBackgroundSession('terminal-name')).id).toBe(
      'bg-new-owner',
    )
  })

  it('allows terminal session names to be reused and resolves the active match', async () => {
    await createBackgroundSession({
      id: 'bg-old',
      name: 'reuse-me',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'old'],
      sessionId: 'conversation-old',
    })
    await markBackgroundSessionKilled('bg-old')

    await createBackgroundSession({
      id: 'bg-new',
      name: 'reuse-me',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'new'],
      sessionId: 'conversation-new',
    })

    expect((await resolveBackgroundSession('reuse-me')).id).toBe('bg-new')
  })

  it('does not overwrite existing metadata on id collision', async () => {
    await createBackgroundSession({
      id: 'bg-collision',
      name: 'first',
      pid: 111,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'one'],
      sessionId: 'conversation-1',
    })

    await expect(
      createBackgroundSession({
        id: 'bg-collision',
        name: 'second',
        pid: 222,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'two'],
        sessionId: 'conversation-2',
      }),
    ).rejects.toThrow('already exists')
    expect((await resolveBackgroundSession('bg-collision')).name).toBe('first')
  })

  it('rejects non-positive pids at creation', async () => {
    await expect(
      createBackgroundSession({
        id: 'bg-zero-pid',
        pid: 0,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'zero'],
        sessionId: 'conversation-zero',
      }),
    ).rejects.toThrow('Invalid background session pid')

    await expect(
      createBackgroundSession({
        id: 'bg-negative-pid',
        pid: -1,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'negative'],
        sessionId: 'conversation-negative',
      }),
    ).rejects.toThrow('Invalid background session pid')

    expect(await listBackgroundSessions()).toEqual([])
  })

  it('registers a session whose log files were created before spawn', async () => {
    const stdoutLogPath = join(
      configDir,
      'bg-sessions',
      'logs',
      'bg-precreated.out.log',
    )
    const stderrLogPath = join(
      configDir,
      'bg-sessions',
      'logs',
      'bg-precreated.err.log',
    )
    await mkdir(join(configDir, 'bg-sessions', 'logs'), {
      recursive: true,
    })
    await writeFile(stdoutLogPath, '')
    await writeFile(stderrLogPath, '')

    const session = await createBackgroundSession({
      id: 'bg-precreated',
      pid: 222,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-1',
      stdoutLogPath,
      stderrLogPath,
      logFilesPrecreated: true,
    })

    expect(session.stdoutLogPath).toBe(stdoutLogPath)
    expect(session.stderrLogPath).toBe(stderrLogPath)
    expect((await resolveBackgroundSession('bg-precreated')).id).toBe(
      'bg-precreated',
    )
  })

  it('preserves caller-owned precreated logs when metadata registration fails', async () => {
    const stdoutLogPath = join(
      configDir,
      'bg-sessions',
      'logs',
      'bg-precreated-collision.out.log',
    )
    const stderrLogPath = join(
      configDir,
      'bg-sessions',
      'logs',
      'bg-precreated-collision.err.log',
    )
    await mkdir(join(configDir, 'bg-sessions', 'logs'), {
      recursive: true,
    })
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(stdoutLogPath, 'stdout already belongs to caller')
    await writeFile(stderrLogPath, 'stderr already belongs to caller')
    await writeFile(
      join(
        configDir,
        'bg-sessions',
        'sessions',
        'bg-precreated-collision.json',
      ),
      JSON.stringify({
        id: 'bg-precreated-collision',
        pid: 111,
        cwd: '/repo',
        status: 'running',
        sessionId: 'conversation-1',
        startedAt: '2026-06-15T08:00:00.000Z',
        updatedAt: '2026-06-15T08:00:00.000Z',
        command: ['gakrcli', '--print', 'one'],
        stdoutLogPath: '/tmp/existing-out.log',
        stderrLogPath: '/tmp/existing-err.log',
      }),
    )

    await expect(
      createBackgroundSession({
        id: 'bg-precreated-collision',
        pid: 222,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'two'],
        sessionId: 'conversation-2',
        stdoutLogPath,
        stderrLogPath,
        logFilesPrecreated: true,
      }),
    ).rejects.toThrow('already exists')

    expect(await Bun.file(stdoutLogPath).text()).toBe(
      'stdout already belongs to caller',
    )
    expect(await Bun.file(stderrLogPath).text()).toBe(
      'stderr already belongs to caller',
    )
  })

  it('cleans up logs created before detecting a metadata id collision', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-log-cleanup.json'),
      JSON.stringify({
        id: 'bg-log-cleanup',
        pid: 111,
        cwd: '/repo',
        status: 'running',
        sessionId: 'conversation-1',
        startedAt: '2026-06-15T08:00:00.000Z',
        updatedAt: '2026-06-15T08:00:00.000Z',
        command: ['gakrcli', '--print', 'one'],
        stdoutLogPath: '/tmp/existing-out.log',
        stderrLogPath: '/tmp/existing-err.log',
      }),
    )

    await expect(
      createBackgroundSession({
        id: 'bg-log-cleanup',
        pid: 222,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'two'],
        sessionId: 'conversation-2',
      }),
    ).rejects.toThrow('already exists')

    expect(
      await Bun.file(
        join(configDir, 'bg-sessions', 'logs', 'bg-log-cleanup.out.log'),
      ).exists(),
    ).toBe(false)
    expect(
      await Bun.file(
        join(configDir, 'bg-sessions', 'logs', 'bg-log-cleanup.err.log'),
      ).exists(),
    ).toBe(false)
  })

  it('marks running sessions stale when their process is gone', async () => {
    await createBackgroundSession({
      id: 'bg-stale',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-1',
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => false,
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed).toHaveLength(1)
    expect(refreshed[0]).toMatchObject({
      id: 'bg-stale',
      status: 'stale',
      updatedAt: '2026-06-15T08:05:00.000Z',
    })
  })

  it('reads metadata written without optional terminal fields', async () => {
    await createBackgroundSession({
      id: 'bg-old-metadata',
      pid: 332,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-old-metadata',
    })

    const oldMetadata = (await listBackgroundSessions())[0]!
    expect(oldMetadata).toMatchObject({
      id: 'bg-old-metadata',
      status: 'running',
    })
    expect('finishedAt' in oldMetadata).toBe(false)
    expect('exitCode' in oldMetadata).toBe(false)
    expect('terminalReason' in oldMetadata).toBe(false)
  })

  it('ignores a terminal fact owned by a different PID', async () => {
    await createBackgroundSession({
      id: 'bg-fact-pid-mismatch',
      pid: 350,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-fact-pid-mismatch',
    })
    await writeTerminalFact('bg-fact-pid-mismatch', 'natural', {
      pid: 351,
      status: 'exited',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 0,
      terminalReason: 'exit_code',
    })

    const session = await resolveBackgroundSession('bg-fact-pid-mismatch')
    expect(session.status).toBe('running')
    expect('exitCode' in session).toBe(false)
  })

  it('ignores a killed terminal fact that carries an exit code', async () => {
    await createBackgroundSession({
      id: 'bg-fact-malformed-kill',
      pid: 352,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-fact-malformed-kill',
    })
    await writeTerminalFact('bg-fact-malformed-kill', 'killed', {
      pid: 352,
      status: 'killed',
      finishedAt: '2026-06-15T08:04:00.000Z',
      terminalReason: 'explicit_kill',
      exitCode: 0,
    })

    const session = await resolveBackgroundSession('bg-fact-malformed-kill')
    expect(session.status).toBe('running')
    expect('exitCode' in session).toBe(false)
  })

  it('keeps an authoritative successful completion stronger than a stale refresh', async () => {
    await createBackgroundSession({
      id: 'bg-natural-success',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-success',
      now: new Date('2026-06-15T08:00:00.000Z'),
    })
    await writeTerminalFact('bg-natural-success', 'natural', {
      pid: 333,
      status: 'exited',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 0,
      terminalReason: 'exit_code',
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => false,
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-natural-success',
      status: 'exited',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 0,
      terminalReason: 'exit_code',
    })
    expect((await listBackgroundSessions())[0]?.status).toBe('exited')
  })

  it('preserves an authoritative nonzero completion and exact exit code', async () => {
    await createBackgroundSession({
      id: 'bg-natural-failure',
      pid: 334,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-failure',
    })
    await writeTerminalFact('bg-natural-failure', 'natural', {
      pid: 334,
      status: 'failed',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 23,
      terminalReason: 'exit_code',
    })

    expect(await resolveBackgroundSession('bg-natural-failure')).toMatchObject({
      status: 'failed',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 23,
      terminalReason: 'exit_code',
    })
  })

  it('gives explicit kill precedence without erasing observed natural details', async () => {
    await createBackgroundSession({
      id: 'bg-kill-precedence',
      pid: 335,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-kill-precedence',
    })
    await writeTerminalFact('bg-kill-precedence', 'natural', {
      pid: 335,
      status: 'failed',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 17,
      terminalReason: 'exit_code',
    })
    await writeTerminalFact('bg-kill-precedence', 'killed', {
      pid: 335,
      status: 'killed',
      finishedAt: '2026-06-15T08:05:00.000Z',
      terminalReason: 'explicit_kill',
    })

    expect(await resolveBackgroundSession('bg-kill-precedence')).toMatchObject({
      status: 'killed',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 17,
      terminalReason: 'explicit_kill',
    })
  })

  it('releases a name when an authoritative natural completion is present', async () => {
    await createBackgroundSession({
      id: 'bg-natural-name-old',
      name: 'natural-name',
      pid: 336,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'old'],
      sessionId: 'conversation-natural-name-old',
    })
    await writeTerminalFact('bg-natural-name-old', 'natural', {
      pid: 336,
      status: 'exited',
      finishedAt: '2026-06-15T08:04:00.000Z',
      exitCode: 0,
      terminalReason: 'exit_code',
    })

    const replacement = await createBackgroundSession({
      id: 'bg-natural-name-new',
      name: 'natural-name',
      pid: 337,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'new'],
      sessionId: 'conversation-natural-name-new',
    })

    expect(replacement.name).toBe('natural-name')
    expect((await resolveBackgroundSession('natural-name')).id).toBe(
      'bg-natural-name-new',
    )
  })

  it('records natural completion only for the exact owning PID', async () => {
    await createBackgroundSession({
      id: 'bg-owner-checked',
      pid: 338,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-owner-checked',
    })

    await expect(
      recordBackgroundSessionNaturalTermination(
        'bg-owner-checked',
        { exitCode: 0 },
        { ownerPid: 339 },
      ),
    ).rejects.toThrow('does not own')
    expect((await resolveBackgroundSession('bg-owner-checked')).status).toBe(
      'running',
    )

    const completed = await recordBackgroundSessionNaturalTermination(
      'bg-owner-checked',
      { exitCode: 0 },
      {
        ownerPid: 338,
        now: new Date('2026-06-15T08:06:00.000Z'),
      },
    )
    expect(completed).toMatchObject({
      status: 'exited',
      finishedAt: '2026-06-15T08:06:00.000Z',
      exitCode: 0,
    })
  })

  it('does not let a late natural finalizer replace the first valid fact', async () => {
    await createBackgroundSession({
      id: 'bg-first-fact',
      pid: 340,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-first-fact',
    })
    await recordBackgroundSessionNaturalTermination(
      'bg-first-fact',
      { exitCode: 19 },
      {
        ownerPid: 340,
        now: new Date('2026-06-15T08:07:00.000Z'),
      },
    )
    await recordBackgroundSessionNaturalTermination(
      'bg-first-fact',
      { exitCode: 0 },
      {
        ownerPid: 340,
        now: new Date('2026-06-15T08:08:00.000Z'),
      },
    )

    expect(await resolveBackgroundSession('bg-first-fact')).toMatchObject({
      status: 'failed',
      finishedAt: '2026-06-15T08:07:00.000Z',
      exitCode: 19,
    })
  })

  it('converges concurrent natural finalizers on one immutable fact', async () => {
    await createBackgroundSession({
      id: 'bg-concurrent-natural',
      pid: 346,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-concurrent-natural',
    })

    const results = await Promise.all([
      recordBackgroundSessionNaturalTermination(
        'bg-concurrent-natural',
        { exitCode: 31 },
        {
          ownerPid: 346,
          now: new Date('2026-06-15T08:10:00.000Z'),
        },
      ),
      recordBackgroundSessionNaturalTermination(
        'bg-concurrent-natural',
        { exitCode: 0 },
        {
          ownerPid: 346,
          now: new Date('2026-06-15T08:11:00.000Z'),
        },
      ),
    ])

    const facts = results.map(result => {
      if (result.finishedAt === undefined || result.exitCode === undefined) {
        throw new Error('natural terminal fact was incomplete')
      }
      return {
        status: result.status,
        finishedAt: result.finishedAt,
        exitCode: result.exitCode,
      }
    })
    expect(new Set(facts.map(fact => JSON.stringify(fact))).size).toBe(1)
    expect([
      {
        status: 'failed',
        finishedAt: '2026-06-15T08:10:00.000Z',
        exitCode: 31,
      },
      {
        status: 'exited',
        finishedAt: '2026-06-15T08:11:00.000Z',
        exitCode: 0,
      },
    ]).toContainEqual(facts[0])
    expect(await resolveBackgroundSession('bg-concurrent-natural')).toMatchObject(
      facts[0]!,
    )
  })

  it('corrects a stale guess with a later exact-owner natural fact', async () => {
    await createBackgroundSession({
      id: 'bg-stale-correction',
      pid: 341,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-stale-correction',
    })
    await refreshBackgroundSessionStatuses({ isProcessAlive: () => false })

    const corrected = await recordBackgroundSessionNaturalTermination(
      'bg-stale-correction',
      { exitCode: 0 },
      { ownerPid: 341 },
    )
    expect(corrected).toMatchObject({ status: 'exited', exitCode: 0 })
  })

  it('does not return or persist stale over a finalizer racing the refresh write', async () => {
    await createBackgroundSession({
      id: 'bg-refresh-race',
      pid: 343,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-refresh-race',
    })
    let releaseWrite!: () => void
    const writeMayContinue = new Promise<void>(resolve => {
      releaseWrite = resolve
    })
    let refreshReachedWrite!: () => void
    const refreshAtWrite = new Promise<void>(resolve => {
      refreshReachedWrite = resolve
    })

    const refreshing = refreshBackgroundSessionStatuses({
      isProcessAlive: () => false,
      _beforeStatusWriteForTesting: async () => {
        refreshReachedWrite()
        await writeMayContinue
      },
    })
    await refreshAtWrite
    await recordBackgroundSessionNaturalTermination(
      'bg-refresh-race',
      { exitCode: 0 },
      { ownerPid: 343 },
    )
    releaseWrite()

    expect((await refreshing)[0]).toMatchObject({
      status: 'exited',
      exitCode: 0,
    })
    expect((await listBackgroundSessions())[0]).toMatchObject({
      status: 'exited',
      exitCode: 0,
    })
  })

  it('records a bounded observed signal without inventing an exit code', async () => {
    await createBackgroundSession({
      id: 'bg-observed-signal',
      pid: 344,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-observed-signal',
    })
    const failed = await recordBackgroundSessionNaturalTermination(
      'bg-observed-signal',
      { signal: 'SIGTERM' },
      { ownerPid: 344 },
    )

    expect(failed).toMatchObject({
      status: 'failed',
      signal: 'SIGTERM',
      terminalReason: 'signal',
    })
    expect('exitCode' in failed).toBe(false)
  })

  it('does not let a late natural finalizer overwrite an explicit kill fact', async () => {
    await createBackgroundSession({
      id: 'bg-killed-absorbing',
      pid: 342,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-killed-absorbing',
    })
    await markBackgroundSessionKilled('bg-killed-absorbing', {
      now: new Date('2026-06-15T08:09:00.000Z'),
    })

    const late = await recordBackgroundSessionNaturalTermination(
      'bg-killed-absorbing',
      { exitCode: 0 },
      { ownerPid: 342 },
    )
    expect(late).toMatchObject({
      status: 'killed',
      finishedAt: '2026-06-15T08:09:00.000Z',
      terminalReason: 'explicit_kill',
    })
    expect(
      await Bun.file(
        terminalFactPath('bg-killed-absorbing', 'natural'),
      ).exists(),
    ).toBe(false)
  })

  it('does not let the sync finalizer overwrite an explicit kill fact', async () => {
    await createBackgroundSession({
      id: 'bg-sync-killed-absorbing',
      pid: 347,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-sync-killed-absorbing',
    })
    await markBackgroundSessionKilled('bg-sync-killed-absorbing', {
      now: new Date('2026-06-15T08:09:30.000Z'),
    })

    recordBackgroundSessionNaturalTerminationSync(
      'bg-sync-killed-absorbing',
      { exitCode: 0 },
      { ownerPid: 347 },
    )

    expect(
      await resolveBackgroundSession('bg-sync-killed-absorbing'),
    ).toMatchObject({
      status: 'killed',
      finishedAt: '2026-06-15T08:09:30.000Z',
      terminalReason: 'explicit_kill',
    })
    expect(
      await Bun.file(
        terminalFactPath('bg-sync-killed-absorbing', 'natural'),
      ).exists(),
    ).toBe(false)
  })

  it('keeps killed strongest when kill and natural completion race', async () => {
    await createBackgroundSession({
      id: 'bg-kill-natural-race',
      pid: 345,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-kill-natural-race',
    })

    await Promise.all([
      recordBackgroundSessionNaturalTermination(
        'bg-kill-natural-race',
        { exitCode: 0 },
        { ownerPid: 345 },
      ),
      markBackgroundSessionKilled('bg-kill-natural-race'),
    ])

    expect(await resolveBackgroundSession('bg-kill-natural-race')).toMatchObject(
      {
        status: 'killed',
        terminalReason: 'explicit_kill',
      },
    )
  })

  it('keeps a marked Windows session running when its exact early token matches', async () => {
    const markerToken = backgroundProcessMarkerToken(TEST_PROCESS_MARKER)
    await createBackgroundSession({
      id: 'bg-marked-windows',
      name: 'marked-windows',
      pid: 333,
      cwd: 'C:\\repo path',
      command: [
        'C:\\Program Files\\nodejs\\node.exe',
        'C:\\repo path\\dist\\cli.mjs',
        markerToken,
        '--session-id',
        'conversation-marked',
        '--print',
        'work',
      ],
      sessionId: 'conversation-marked',
      processMarker: TEST_PROCESS_MARKER,
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () =>
        `"C:\\Program Files\\nodejs\\node.exe" "C:\\repo path\\dist\\cli.mjs" ${markerToken} --session-id conversation-marked --print work`,
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-marked-windows',
      status: 'running',
      updatedAt: '2026-06-15T08:00:00.000Z',
    })
    await expect(
      createBackgroundSession({
        id: 'bg-marked-windows-contender',
        name: 'marked-windows',
        pid: 334,
        cwd: '/repo',
        command: ['gakrcli', '--print', 'contender'],
        sessionId: 'conversation-contender',
      }),
    ).rejects.toThrow('already exists')
  })

  it('marks a marked session stale when the same session id has a different marker', async () => {
    const markerToken = backgroundProcessMarkerToken(TEST_PROCESS_MARKER)
    await createBackgroundSession({
      id: 'bg-marked-wrong-marker',
      pid: 333,
      cwd: '/repo',
      command: [
        'node',
        '/repo/gakrcli',
        markerToken,
        '--session-id',
        'conversation-marked',
      ],
      sessionId: 'conversation-marked',
      processMarker: TEST_PROCESS_MARKER,
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () =>
        `node /repo/gakrcli ${backgroundProcessMarkerToken(OTHER_PROCESS_MARKER)} --session-id conversation-marked`,
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-marked-wrong-marker',
      status: 'stale',
      updatedAt: '2026-06-15T08:05:00.000Z',
    })
  })

  it('keeps a marked session unknown when its live command is unreadable', async () => {
    const markerToken = backgroundProcessMarkerToken(TEST_PROCESS_MARKER)
    await createBackgroundSession({
      id: 'bg-marked-unreadable',
      pid: 333,
      cwd: '/repo',
      command: ['node', '/repo/gakrcli', markerToken, '--print', 'work'],
      sessionId: 'conversation-marked',
      processMarker: TEST_PROCESS_MARKER,
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () => null,
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-marked-unreadable',
      status: 'unknown',
      updatedAt: '2026-06-15T08:05:00.000Z',
    })
  })

  it('keeps running sessions fresh when their process identity still matches', async () => {
    await createBackgroundSession({
      id: 'bg-running',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--session-id', 'conversation-1', '--print', 'work'],
      sessionId: 'conversation-1',
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () =>
        'node gakrcli --session-id conversation-1 --print work',
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-running',
      status: 'running',
      updatedAt: '2026-06-15T08:00:00.000Z',
    })
  })

  it('keeps PR-resume sessions fresh when the live command matches the stored invocation', async () => {
    await createBackgroundSession({
      id: 'bg-from-pr',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--from-pr', '1642', '--print'],
      sessionId: '550e8400-e29b-41d4-a716-446655440000',
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () => 'node gakrcli --from-pr 1642 --print',
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-from-pr',
      status: 'running',
      updatedAt: '2026-06-15T08:00:00.000Z',
    })
  })

  it('marks sessions stale when a live PID no longer matches the session command', async () => {
    await createBackgroundSession({
      id: 'bg-reused-pid',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--session-id', 'conversation-1', '--print', 'work'],
      sessionId: 'conversation-1',
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () => 'unrelated-process',
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-reused-pid',
      status: 'stale',
      updatedAt: '2026-06-15T08:05:00.000Z',
    })
  })

  it('marks sessions unknown when a live PID command identity cannot be read', async () => {
    await createBackgroundSession({
      id: 'bg-unreadable-pid',
      pid: 333,
      cwd: '/repo',
      command: ['gakrcli', '--session-id', 'conversation-1', '--print', 'work'],
      sessionId: 'conversation-1',
      now: new Date('2026-06-15T08:00:00.000Z'),
    })

    const refreshed = await refreshBackgroundSessionStatuses({
      isProcessAlive: () => true,
      getProcessCommand: () => null,
      now: new Date('2026-06-15T08:05:00.000Z'),
    })

    expect(refreshed[0]).toMatchObject({
      id: 'bg-unreadable-pid',
      status: 'unknown',
      updatedAt: '2026-06-15T08:05:00.000Z',
    })
    expect(isTerminalBackgroundSession(refreshed[0]!)).toBe(false)
  })

  it('marks a session killed without deleting its logs or metadata', async () => {
    await createBackgroundSession({
      id: 'bg-kill',
      name: 'reusable-after-kill',
      pid: 444,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'work'],
      sessionId: 'conversation-1',
    })

    const killed = await markBackgroundSessionKilled('bg-kill', {
      now: new Date('2026-06-15T08:10:00.000Z'),
    })

    expect(killed.status).toBe('killed')
    expect(killed.updatedAt).toBe('2026-06-15T08:10:00.000Z')
    expect((await listBackgroundSessions()).map(s => s.id)).toEqual(['bg-kill'])

    const replacement = await createBackgroundSession({
      id: 'bg-after-kill',
      name: 'reusable-after-kill',
      pid: 445,
      cwd: '/repo',
      command: ['gakrcli', '--print', 'new work'],
      sessionId: 'conversation-after-kill',
    })
    expect(replacement.name).toBe('reusable-after-kill')
  })

  it('ignores malformed metadata files instead of returning unsafe sessions', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bad.json'),
      JSON.stringify({
        id: 'bg-bad',
        pid: 123,
        status: 'running',
      }),
    )

    expect(await listBackgroundSessions()).toEqual([])
  })

  it('ignores metadata with a non-positive pid', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-zero-pid.json'),
      JSON.stringify({
        id: 'bg-zero-pid',
        pid: 0,
        cwd: '/repo',
        status: 'running',
        sessionId: 'conversation-1',
        startedAt: '2026-06-15T08:00:00.000Z',
        updatedAt: '2026-06-15T08:00:00.000Z',
        command: ['gakrcli', '--print', 'work'],
        stdoutLogPath: '/tmp/stdout.log',
        stderrLogPath: '/tmp/stderr.log',
      }),
    )

    expect(await listBackgroundSessions()).toEqual([])
  })

  it('ignores metadata whose id does not match its filename', async () => {
    await mkdir(join(configDir, 'bg-sessions', 'sessions'), {
      recursive: true,
    })
    await writeFile(
      join(configDir, 'bg-sessions', 'sessions', 'bg-file.json'),
      JSON.stringify({
        id: 'bg-other',
        pid: 123,
        cwd: '/repo',
        status: 'running',
        sessionId: 'conversation-1',
        startedAt: '2026-06-15T08:00:00.000Z',
        updatedAt: '2026-06-15T08:00:00.000Z',
        command: ['gakrcli', '--print', 'work'],
        stdoutLogPath: '/tmp/stdout.log',
        stderrLogPath: '/tmp/stderr.log',
      }),
    )

    expect(await listBackgroundSessions()).toEqual([])
  })
})

describe('isBackgroundSessionProcessAlive process identity', () => {
  const session: BackgroundSession = {
    id: 'bg-identity',
    pid: 4242,
    cwd: '/repo',
    status: 'running',
    startedAt: '2026-07-01T08:00:00.000Z',
    updatedAt: '2026-07-01T08:00:00.000Z',
    // sessionId deliberately absent from the command lines below so the stored
    // launch invocation (command) is what has to match.
    sessionId: 'conversation-identity',
    command: ['node', 'gakrcli', '1642'],
    stdoutLogPath: '/tmp/stdout.log',
    stderrLogPath: '/tmp/stderr.log',
  }
  const markerToken = backgroundProcessMarkerToken(TEST_PROCESS_MARKER)
  const markedSession: BackgroundSession = {
    ...session,
    processMarker: TEST_PROCESS_MARKER,
    command: [
      '/opt/Open Claude/node',
      '/repo path/dist/cli.mjs',
      markerToken,
      '--session-id',
      session.sessionId,
      '--print',
      'work',
    ],
  }

  it('does not treat a reused PID whose command merely contains the arg as alive (#1770)', () => {
    // The live process at this PID is unrelated: its final token "16420" only
    // contains the stored selector "1642" as a substring. Ordered substring
    // matching wrongly reported this session as alive, so `kill` could target
    // the wrong process.
    const alive = isBackgroundSessionProcessAlive(session, {
      isProcessAlive: () => true,
      getProcessCommand: () => 'node gakrcli 16420 --serve',
    })
    expect(alive).toBe(false)
  })

  it('still recognizes the real process by exact command tokens', () => {
    const alive = isBackgroundSessionProcessAlive(session, {
      isProcessAlive: () => true,
      getProcessCommand: () => 'node gakrcli 1642 --serve',
    })
    expect(alive).toBe(true)
  })

  it('matches on the session id when it is present on the command line', () => {
    const alive = isBackgroundSessionProcessAlive(session, {
      isProcessAlive: () => true,
      getProcessCommand: () => 'node gakrcli conversation-identity',
    })
    expect(alive).toBe(true)
  })

  it('does not fall back to the session id when marked process identity is missing', () => {
    const result = verifyBackgroundSessionProcessIdentity(markedSession, {
      isProcessAlive: () => true,
      getProcessCommand: () =>
        '/opt/Open Claude/node /repo path/dist/cli.mjs --session-id conversation-identity --print work',
    })

    expect(result.state).toBe('mismatch')
  })

  it('matches a marked Unix command with spaced executable and entrypoint paths', () => {
    const result = verifyBackgroundSessionProcessIdentity(markedSession, {
      isProcessAlive: () => true,
      getProcessCommand: () =>
        `/opt/Open Claude/node /repo path/dist/cli.mjs ${markerToken} --session-id conversation-identity --print work`,
    })

    expect(result.state).toBe('matches')
  })

  it('does not accept a missing, wrong, or shifted marker for a marked session', () => {
    const prefix = '/opt/Open Claude/node /repo path/dist/cli.mjs'
    const commands = [
      `${prefix} --print work --session-id conversation-identity`,
      `${prefix} ${backgroundProcessMarkerToken(OTHER_PROCESS_MARKER)} --session-id conversation-identity --print work`,
      `${prefix} --print ${markerToken} --session-id conversation-identity work`,
    ]

    expect(
      commands.map(
        command =>
          verifyBackgroundSessionProcessIdentity(markedSession, {
            isProcessAlive: () => true,
            getProcessCommand: () => command,
          }).state,
      ),
    ).toEqual(['mismatch', 'mismatch', 'mismatch'])
  })

  it('does not match marker prefix, suffix, or prompt-only collisions', () => {
    const prefix = '/opt/Open Claude/node /repo path/dist/cli.mjs'
    const commands = [
      `${prefix} prefix-${markerToken} --session-id conversation-identity`,
      `${prefix} ${markerToken}-suffix --session-id conversation-identity`,
      `${prefix} --print -- ${markerToken}`,
    ]

    expect(
      commands.map(
        command =>
          verifyBackgroundSessionProcessIdentity(markedSession, {
            isProcessAlive: () => true,
            getProcessCommand: () => command,
          }).state,
      ),
    ).toEqual(['mismatch', 'mismatch', 'mismatch'])
  })

  it('distinguishes truncated marked identity from a shorter unrelated command', () => {
    const prefix = '/opt/Open Claude/node /repo path/dist/cli.mjs'
    const withinMarker = markerToken.slice(0, -8)
    const states = [
      verifyBackgroundSessionProcessIdentity(markedSession, {
        isProcessAlive: () => true,
        getProcessCommand: () => prefix,
      }).state,
      verifyBackgroundSessionProcessIdentity(markedSession, {
        isProcessAlive: () => true,
        getProcessCommand: () => `${prefix} ${withinMarker}`,
      }).state,
      verifyBackgroundSessionProcessIdentity(markedSession, {
        isProcessAlive: () => true,
        getProcessCommand: () => 'unrelated short command',
      }).state,
    ]

    expect(states).toEqual(['unreadable', 'unreadable', 'mismatch'])
  })

  it('treats a marked session whose stored command omits its marker as unreadable', () => {
    const result = verifyBackgroundSessionProcessIdentity(
      {
        ...markedSession,
        command: ['node', 'gakrcli', '--print', 'work'],
      },
      {
        isProcessAlive: () => true,
        getProcessCommand: () => 'node gakrcli --print work',
      },
    )

    expect(result.state).toBe('unreadable')
  })

  it('does not match the session id as a substring of a larger token (#1770)', () => {
    // A short id must not match an unrelated live command that merely contains
    // it inside a longer token — the same reused-PID collision class as the
    // command-arg path. Command args are absent from the live line so only the
    // session-id branch can produce a match here.
    const shortIdSession: BackgroundSession = {
      ...session,
      sessionId: 'sess-1',
      command: ['node', 'gakrcli', 'unused-token'],
    }
    const alive = isBackgroundSessionProcessAlive(shortIdSession, {
      isProcessAlive: () => true,
      getProcessCommand: () => 'node gakrcli sess-100 --serve',
    })
    expect(alive).toBe(false)
  })

  it('matches the session id only as a whole token', () => {
    const shortIdSession: BackgroundSession = {
      ...session,
      sessionId: 'sess-1',
      command: ['node', 'gakrcli', 'unused-token'],
    }
    const alive = isBackgroundSessionProcessAlive(shortIdSession, {
      isProcessAlive: () => true,
      getProcessCommand: () => 'node gakrcli sess-1 --serve',
    })
    expect(alive).toBe(true)
  })

  it('matches a stored multi-word prompt arg across command tokens (#1770)', () => {
    // A prompt like "refactor auth" is stored as a single argv entry but `ps`
    // renders it as separate words; the matcher must span both. The session id
    // is absent from the live line so the command args are what must match.
    const promptSession: BackgroundSession = {
      ...session,
      sessionId: 'conversation-absent',
      command: ['node', 'gakrcli', '--print', 'refactor auth'],
    }
    const alive = isBackgroundSessionProcessAlive(promptSession, {
      isProcessAlive: () => true,
      getProcessCommand: () =>
        'node gakrcli --print refactor auth --serve',
    })
    expect(alive).toBe(true)
  })

  it('matches a quoted Windows command line with a spaced exe path and prompt (#1770)', () => {
    // Windows `Get-CimInstance ... CommandLine` returns the raw command line
    // with quoted paths/prompts, so a whitespace split fuses quotes onto the
    // edge tokens (`"C:\Program`, `node.exe"`, `"refactor`, `auth"`). The stored
    // argv holds those values unquoted, so without quote trimming the contiguous
    // run never matched and a live `--from-pr` resume (whose only identity path
    // is the stored command) was wrongly marked stale.
    const windowsSession: BackgroundSession = {
      ...session,
      sessionId: 'conversation-absent',
      command: [
        'C:\\Program Files\\nodejs\\node.exe',
        'C:\\repo\\dist\\cli.mjs',
        '--from-pr',
        '1642',
        '--print',
        'refactor auth',
      ],
    }
    const alive = isBackgroundSessionProcessAlive(windowsSession, {
      isProcessAlive: () => true,
      getProcessCommand: () =>
        '"C:\\Program Files\\nodejs\\node.exe" C:\\repo\\dist\\cli.mjs --from-pr 1642 --print "refactor auth"',
    })
    expect(alive).toBe(true)
  })

  it('quote trimming does not reopen the substring collision (#1770)', () => {
    // Trimming surrounding quotes must not degrade to substring matching: a
    // quoted live token "16420" still only contains the stored selector "1642",
    // so it must not satisfy the lookup.
    const alive = isBackgroundSessionProcessAlive(session, {
      isProcessAlive: () => true,
      getProcessCommand: () => '"node" gakrcli "16420" --serve',
    })
    expect(alive).toBe(false)
  })

  it('does not treat interspersed stored tokens as alive (#1770)', () => {
    // The stored tokens all appear on the live command line but only as an
    // ordered subsequence with unrelated tokens ("attacker", "extra") wedged
    // between them, i.e. a different process at a reused PID. Requiring a
    // contiguous whole-token run rejects this token-insertion collision; a
    // subsequence match would wrongly report it alive and risk killing the
    // wrong process.
    const alive = isBackgroundSessionProcessAlive(session, {
      isProcessAlive: () => true,
      getProcessCommand: () => 'node attacker gakrcli extra 1642 --serve',
    })
    expect(alive).toBe(false)
  })

  it('reports a dead process regardless of command line', () => {
    const alive = isBackgroundSessionProcessAlive(session, {
      isProcessAlive: () => false,
      getProcessCommand: () => 'node gakrcli 1642',
    })
    expect(alive).toBe(false)
  })

  it('distinguishes missing, matching, mismatched, and unreadable live processes', () => {
    const states = [
      verifyBackgroundSessionProcessIdentity(session, {
        isProcessAlive: () => false,
        getProcessCommand: () => 'not read',
      }),
      verifyBackgroundSessionProcessIdentity(session, {
        isProcessAlive: () => true,
        getProcessCommand: () => 'node gakrcli 1642 --serve',
      }),
      verifyBackgroundSessionProcessIdentity(session, {
        isProcessAlive: () => true,
        getProcessCommand: () => 'node unrelated --serve',
      }),
      verifyBackgroundSessionProcessIdentity(session, {
        isProcessAlive: () => true,
        getProcessCommand: () => null,
      }),
    ]

    expect(states.map(result => result.state)).toEqual([
      'not-running',
      'matches',
      'mismatch',
      'unreadable',
    ])
    expect(
      states.every(result => result.backgroundSessionId === session.id),
    ).toBe(true)
    expect(states.every(result => result.pid === session.pid)).toBe(true)
  })

  it('treats exit during command lookup as not running', () => {
    let aliveChecks = 0

    const result = verifyBackgroundSessionProcessIdentity(session, {
      isProcessAlive: () => ++aliveChecks === 1,
      getProcessCommand: () => null,
    })

    expect(result.state).toBe('not-running')
    expect(aliveChecks).toBe(2)
  })

  it('treats an access-denied liveness probe as unreadable', () => {
    const result = verifyBackgroundSessionProcessIdentity(session, {
      signalProcess: () => {
        throw Object.assign(new Error('access denied'), { code: 'EPERM' })
      },
      getProcessCommand: () => {
        throw new Error('command lookup must not run without confirmed liveness')
      },
    })

    expect(result.state).toBe('unreadable')
  })

  it('maps throwing injected liveness and command probes to unreadable', () => {
    const livenessError = verifyBackgroundSessionProcessIdentity(session, {
      isProcessAlive: () => {
        throw new Error('private liveness details')
      },
      getProcessCommand: () => 'not read',
    })
    const commandError = verifyBackgroundSessionProcessIdentity(session, {
      isProcessAlive: () => true,
      getProcessCommand: () => {
        throw new Error('private command details')
      },
    })

    expect(livenessError.state).toBe('unreadable')
    expect(commandError.state).toBe('unreadable')
  })

  it('treats empty command output as unreadable', () => {
    for (const command of ['', '   ']) {
      const result = verifyBackgroundSessionProcessIdentity(session, {
        isProcessAlive: () => true,
        getProcessCommand: () => command,
      })

      expect(result.state).toBe('unreadable')
    }
  })
})

describe('verifyBackgroundSessionProcessIdentityAsync', () => {
  const session: BackgroundSession = {
    id: 'bg-identity-async',
    pid: 4242,
    cwd: '/repo',
    status: 'running',
    startedAt: '2026-07-01T08:00:00.000Z',
    updatedAt: '2026-07-01T08:00:00.000Z',
    sessionId: 'conversation-identity-async',
    command: ['node', 'gakrcli', '1642'],
    stdoutLogPath: '/tmp/stdout.log',
    stderrLogPath: '/tmp/stderr.log',
  }

  it('settles promptly as aborted when the command lookup is aborted', async () => {
    const abort = new AbortController()
    const verifying = verifyBackgroundSessionProcessIdentityAsync(session, {
      isProcessAlive: () => true,
      getProcessCommandAsync: async (_pid, { signal }) => {
        await new Promise<void>(resolve => {
          signal?.addEventListener('abort', () => resolve(), { once: true })
        })
        return null
      },
      signal: abort.signal,
    })

    let settled = false
    void verifying.then(() => {
      settled = true
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(settled).toBe(false)

    abort.abort()
    // An aborted lookup observed nothing: it is 'aborted', not
    // 'unreadable', so the wait timeout boundary can re-observe with a
    // fresh lookup instead of reporting the process unreadable
    // (maintainer review 5948202472 on #2497).
    await expect(verifying).resolves.toMatchObject({ state: 'aborted' })
  })

  it('reads the live command through the real async lookup', async () => {
    const { getProcessCommandAsync } = await import(
      '../utils/genericProcessUtils.js'
    )
    const command = await getProcessCommandAsync(process.pid, { timeout: 5_000 })
    expect(typeof command).toBe('string')
    expect(command?.length).toBeGreaterThan(0)
    expect(await getProcessCommandAsync(42424242)).toBeNull()
  }, 15_000)
})

// Whether the temp filesystem folds filename case. The case-variant
// fixtures that need two distinct directory entries (a canonical file
// and a separate alias spelling) cannot exist on a case-insensitive
// registry, so they are skipped there; the single-entry layout is
// covered by a test that branches on the same probe at run time
// (CodeRabbit #2497 review 5957376769). Probed once in the temp
// directory, where the per-test registries live too.
const CASE_INSENSITIVE_FS = ((): boolean => {
  const probeDir = mkdtempSync(join(tmpdir(), 'gakrcli-case-probe-'))
  try {
    const probe = join(probeDir, 'probe.json')
    writeFileSync(probe, '{}')
    try {
      statSync(join(probeDir, 'PROBE.json'))
      return true
    } catch {
      return false
    }
  } finally {
    rmSync(probeDir, { recursive: true, force: true })
  }
})()

describe('background session wait strict reads', () => {
  let configDir: string

  function metadataPath(id: string): string {
    return join(configDir, 'bg-sessions', 'sessions', `${id}.json`)
  }

  function terminalFactPath(id: string, kind: 'natural' | 'killed'): string {
    return join(configDir, 'bg-sessions', 'terminal', `${id}.${kind}.json`)
  }

  // Links a case-variant path to its canonical file, reproducing how a
  // case-insensitive registry opens one file under both spellings. On a
  // case-insensitive filesystem the variant already resolves to the
  // canonical file, so creating the link would fail with EEXIST — the
  // native aliasing is the fixture there, and no link is created
  // (CodeRabbit #2497 review 5954753623).
  async function linkCaseVariant(
    canonical: string,
    variant: string,
  ): Promise<void> {
    try {
      await stat(variant)
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error
      await symlink(canonical, variant)
    }
  }

  async function waitErrorCode(
    operation: () => Promise<unknown>,
  ): Promise<string | undefined> {
    try {
      await operation()
      return undefined
    } catch (error) {
      if (error instanceof BackgroundSessionWaitError) return error.code
      throw error
    }
  }

  function recordSyncSleepDurations(run: () => void) {
    let elapsed = 0
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => elapsed++)
    const sleeps: Array<{ elapsed: number; duration: number }> = []
    const sleep = jest.spyOn(Atomics, 'wait').mockImplementation((_, __, ___, timeout) => {
      const duration = timeout ?? 0
      sleeps.push({ elapsed, duration })
      elapsed += duration
      return 'timed-out' as const
    })
    try {
      run()
      return sleeps
    } finally {
      sleep.mockRestore()
      clock.mockRestore()
    }
  }

  beforeEach(async () => {
    configDir = await mkdtemp(join(tmpdir(), 'gakrcli-bg-wait-registry-'))
    _setBackgroundSessionsRootForTesting(join(configDir, 'bg-sessions'))
  })

  afterEach(async () => {
    _setBackgroundSessionsRootForTesting(undefined)
    await rm(configDir, { force: true, recursive: true })
  })

  it('resolves an exact ID with authoritative terminal facts applied', async () => {
    const session = await createBackgroundSession({
      id: 'bg-wait-1',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })
    await recordBackgroundSessionNaturalTermination(
      'bg-wait-1',
      { exitCode: 3 },
      { ownerPid: session.pid },
    )

    const resolved = await resolveBackgroundSessionForWait('bg-wait-1')

    expect(resolved.id).toBe('bg-wait-1')
    expect(resolved.status).toBe('failed')
    expect(resolved.exitCode).toBe(3)
    expect(resolved.terminalReason).toBe('exit_code')
  })

  it('ignores a terminal fact published by another PID during name resolution', async () => {
    await createBackgroundSession({
      id: 'bg-wait-1',
      name: 'target',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })
    // A valid fact from another PID (e.g. a previous incarnation of the
    // id): the non-strict registry reader ignores it via applyTerminalFacts,
    // so name resolution must select the live session instead of failing
    // with metadata_replaced (CodeRabbit #2497).
    await mkdir(join(configDir, 'bg-sessions', 'terminal'), { recursive: true })
    await writeFile(
      terminalFactPath('bg-wait-1', 'natural'),
      JSON.stringify({
        version: 1,
        id: 'bg-wait-1',
        pid: 999999,
        status: 'failed',
        finishedAt: '2026-07-01T08:00:00.000Z',
        terminalReason: 'exit_code',
        exitCode: 3,
      }),
    )

    const resolved = await resolveBackgroundSessionForWait('target')
    expect(resolved.id).toBe('bg-wait-1')
    expect(resolved.status).toBe('running')

    // The pinned read still succeeds with the foreign fact ignored; only a
    // changed metadata PID reports replacement.
    const pinned = await readPinnedBackgroundSessionForWait({
      id: 'bg-wait-1',
      pid: 424242,
    })
    expect(pinned.status).toBe('running')
  })

  it('never reports metadata_malformed for sessions created during name resolution', async () => {
    // writeNewSession publishes atomically (temp file + rename), so a
    // name/prefix scan racing a creation must never read a partially-written
    // metadata document as malformed (CodeRabbit #2497).
    await createBackgroundSession({
      id: 'bg-wait-1',
      name: 'target',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })
    // Both groups are awaited with allSettled, so a rejection in either
    // group cannot skip the other group's join: teardown must never run
    // while a creation is still using the registry root (CodeRabbit
    // #2497 review 5963778469).
    const creations = Promise.allSettled(
      Array.from({ length: 8 }, (_, index) =>
        createBackgroundSession({
          id: `bg-wait-new-${index}`,
          pid: 424250 + index,
          cwd: '/repo',
          command: ['sleep', '30'],
          sessionId: `sess-wait-new-${index}`,
        }),
      ),
    )
    const scans = Promise.allSettled(
      Array.from({ length: 40 }, () =>
        waitErrorCode(() => resolveBackgroundSessionForWait('target')),
      ),
    )
    const [creationResults, scanResults] = await Promise.all([
      creations,
      scans,
    ])
    expect(
      creationResults.every(result => result.status === 'fulfilled'),
    ).toBe(true)
    expect(
      scanResults.every(
        result => result.status === 'fulfilled' && result.value === undefined,
      ),
    ).toBe(true)
  })

  it('resolves by live name, ID prefix, and terminal name in selection order', async () => {
    await createBackgroundSession({
      id: 'bg-waaa1',
      name: 'nightly',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-waaa1',
    })
    const live = await createBackgroundSession({
      id: 'bg-wbbb2',
      name: 'worker',
      pid: 424243,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wbbb2',
    })
    await recordBackgroundSessionNaturalTermination(
      'bg-waaa1',
      { exitCode: 0 },
      { ownerPid: 424242 },
    )
    // A competing session whose ID starts with `worker`: without
    // live-name precedence the ID-prefix fallback would select it, so
    // the `worker` assertion below only passes when the live name
    // match wins (CodeRabbit #2497 review 5963778469).
    await createBackgroundSession({
      id: 'worker-cccc3',
      name: 'other',
      pid: 424244,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-cccc3',
    })

    expect(
      (
        await resolveBackgroundSessionForWait('worker', {
          isProcessAlive: () => true,
          getProcessCommandAsync: async () => 'sleep 30',
        })
      ).id,
    ).toBe('bg-wbbb2')
    expect((await resolveBackgroundSessionForWait('bg-wbbb')).id).toBe(
      'bg-wbbb2',
    )
    expect((await resolveBackgroundSessionForWait('nightly')).id).toBe('bg-waaa1')
    expect(live.id).toBe('bg-wbbb2')
  })

  it('lets a live name match win over an exited row with a malformed terminal fact', async () => {
    // Regression test for CodeRabbit #2497 review 5963778469: an old
    // exited `worker` row whose terminal fact is malformed must not
    // block a newer live `worker` — the old row cannot become live, so
    // its facts are read only when selection reaches it. The persisted
    // exited status below is what the reconciler writes back after
    // applying a terminal fact.
    const old = await createBackgroundSession({
      id: 'bg-old1',
      name: 'worker',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-old1',
    })
    await recordBackgroundSessionNaturalTermination(
      'bg-old1',
      { exitCode: 0 },
      { ownerPid: 424242 },
    )
    await writeFile(
      metadataPath('bg-old1'),
      JSON.stringify({ ...old, status: 'exited' }),
    )
    await writeFile(terminalFactPath('bg-old1', 'natural'), '{not json')
    await createBackgroundSession({
      id: 'bg-new2',
      name: 'worker',
      pid: 424243,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-new2',
    })

    const resolved = await resolveBackgroundSessionForWait('worker', {
      isProcessAlive: () => true,
      getProcessCommandAsync: async () => 'sleep 30',
    })

    expect(resolved.id).toBe('bg-new2')
  })

  it('still reports metadata_malformed when an exited row with a malformed terminal fact is selected', async () => {
    // Same fixture as the live-wins test above, but with no live
    // `worker` to select: selection reaches the exited row, so its
    // malformed fact still reports exit 4 (CodeRabbit #2497 review
    // 5963778469).
    const old = await createBackgroundSession({
      id: 'bg-old1',
      name: 'worker',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-old1',
    })
    await recordBackgroundSessionNaturalTermination(
      'bg-old1',
      { exitCode: 0 },
      { ownerPid: 424242 },
    )
    await writeFile(
      metadataPath('bg-old1'),
      JSON.stringify({ ...old, status: 'exited' }),
    )
    await writeFile(terminalFactPath('bg-old1', 'natural'), '{not json')

    expect(
      await waitErrorCode(() =>
        resolveBackgroundSessionForWait('worker', {
          isProcessAlive: () => true,
          getProcessCommandAsync: async () => 'sleep 30',
        }),
      ),
    ).toBe('metadata_malformed')
  })

  it('treats a stored-ID mismatch in the exact-ID file as missing and resolves by name', async () => {
    // Regression test for CodeRabbit #2497 review 5953263672: on a
    // case-insensitive registry `wait BG-ab` opens `bg-ab.json`, whose
    // stored id (`bg-ab`) differs from the requested ID. The strict
    // reader must treat that read as missing — not malformed — so name
    // matching can still select the session named `BG-ab`. The symlink
    // reproduces the case-insensitive open on a case-sensitive
    // filesystem: the same file is reachable under both case variants.
    await createBackgroundSession({
      id: 'bg-ab',
      name: 'BG-ab',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-bg-ab',
    })
    await linkCaseVariant(metadataPath('bg-ab'), metadataPath('BG-ab'))

    const resolved = await resolveBackgroundSessionForWait('BG-ab')

    expect(resolved.id).toBe('bg-ab')
    expect(resolved.name).toBe('BG-ab')
  })

  it('returns not found instead of malformed when no name matches a stored-ID mismatch', async () => {
    // Same case-insensitive exact-ID mismatch as above, but no session
    // is named `BG-ab`: the user must get `not_found`, not a
    // malformed-metadata error (CodeRabbit #2497 review 5953263672).
    await createBackgroundSession({
      id: 'bg-ab',
      name: 'other-name',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-bg-ab',
    })
    await linkCaseVariant(metadataPath('bg-ab'), metadataPath('BG-ab'))

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('BG-ab')),
    ).toBe('not_found')
  })

  it('keeps failing closed when a pinned re-read has a stored-ID mismatch', async () => {
    // The mismatch-as-missing rule applies to the resolver's exact-ID
    // path only: a pinned re-read whose stored id differs from the
    // pinned id is a replaced document and must still fail with exit
    // code 4 instead of retargeting (CodeRabbit #2497 review
    // 5953263672).
    await createBackgroundSession({
      id: 'bg-ab',
      name: 'BG-ab',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-bg-ab',
    })
    await linkCaseVariant(metadataPath('bg-ab'), metadataPath('BG-ab'))

    expect(
      await waitErrorCode(() =>
        readPinnedBackgroundSessionForWait({ id: 'BG-ab', pid: 424242 }),
      ),
    ).toBe('metadata_malformed')
  })

  it('fails closed when an enumerated row has a stored ID with no canonical file', async () => {
    // Regression test for CodeRabbit #2497 review 5954753623: a row
    // whose stored id differs from its filename and names no valid
    // canonical row must fail the lookup instead of being skipped
    // silently. The stray row below carries the requested name, so
    // skipping it would pin the other prefix candidate and report the
    // wrong session; only a row that aliases a valid canonical row
    // (the case-variant fixtures above) may be skipped.
    await createBackgroundSession({
      id: 'bg-job2',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-job2',
    })
    await createBackgroundSession({
      id: 'bg-other',
      name: 'bg-job',
      pid: 424243,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-other',
    })
    // Move the row under a filename its stored id does not name, with
    // no canonical file left behind: bg-job1.json holds a session
    // whose stored id is bg-other, and bg-other.json no longer exists.
    await rename(metadataPath('bg-other'), metadataPath('bg-job1'))

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('bg-job')),
    ).toBe('metadata_malformed')
  })

  it('fails closed when an enumerated row claims another session id from a different file', async () => {
    // Regression test for CodeRabbit #2497 review 5956497652: a valid
    // canonical row does not make a mismatch an alias. The row below
    // lives in bg-job1.json but stores id bg-other, while bg-other.json
    // is a separate valid session — so the row is a stray document
    // whose stored name (bg-job) could match the target, and skipping
    // it would pin the bg-job2 prefix candidate instead of failing.
    // Only a mismatch whose row and canonical reads opened the same
    // file (the case-variant fixtures above) may be retained.
    await createBackgroundSession({
      id: 'bg-job2',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-job2',
    })
    await createBackgroundSession({
      id: 'bg-other',
      name: 'bg-job',
      pid: 424243,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-other',
    })
    // Move the row under a filename its stored id does not name, then
    // write a separate valid canonical file directly: recreating the
    // session via createBackgroundSession would fail on the per-id log
    // files, which the rename leaves behind.
    await rename(metadataPath('bg-other'), metadataPath('bg-job1'))
    const canonicalRaw = JSON.parse(
      await readFile(metadataPath('bg-job1'), 'utf8'),
    ) as Record<string, unknown>
    canonicalRaw.name = 'other-name'
    canonicalRaw.sessionId = 'sess-other2'
    await writeFile(metadataPath('bg-other'), JSON.stringify(canonicalRaw))

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('bg-job')),
    ).toBe('metadata_malformed')
  })

  it('retains a verified case-variant alias as the only candidate for its name', async () => {
    // Regression test for CodeRabbit #2497 review 5956497652, kept as
    // the TWO-ENTRY deduplication test (CodeRabbit #2497 review
    // 5957376769): on a case-sensitive filesystem the symlink makes
    // both spellings list the same file, so resolving the live name
    // once proves the deduplication — without it the same file would
    // appear twice and the name would report ambiguous. On a
    // case-insensitive registry the canonical row may be enumerated
    // only under its case variant, so a verified alias must still be
    // retained as a candidate instead of skipped — otherwise the live
    // named session loses to the unrelated bg-job2 prefix match. The
    // only-one-spelling-listed layout is covered by the next test.
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)', 'sess-bg-other'],
      { stdio: 'ignore' },
    )
    if (child.pid === undefined) throw new Error('spawned child has no pid')
    try {
      await createBackgroundSession({
        id: 'bg-other',
        name: 'bg-job',
        pid: child.pid,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: 'sess-bg-other',
      })
      await createBackgroundSession({
        id: 'bg-job2',
        pid: 424242,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: 'sess-job2',
      })
      await linkCaseVariant(metadataPath('bg-other'), metadataPath('BG-other'))

      const resolved = await resolveBackgroundSessionForWait('bg-job')
      expect(resolved.id).toBe('bg-other')
      expect(resolved.name).toBe('bg-job')
    } finally {
      child.kill()
    }
  })

  it('resolves by name when only the case-variant spelling is listed', async () => {
    // Regression test for CodeRabbit #2497 review 5957376769: the
    // two-entry fixture above proves deduplication, but on a
    // case-sensitive filesystem both spellings are listed there, so it
    // cannot prove the resolver handles the layout where the canonical
    // row is enumerated ONLY under its case variant. Rename the row
    // through an intermediate filename to BG-other.json — a direct
    // rename to the case variant is a no-op on a case-insensitive
    // filesystem — and assert only that spelling is listed before
    // resolving bg-job. On a case-insensitive registry the alias
    // spelling opens the canonical file, so the name resolves; on a
    // case-sensitive registry the canonical file is genuinely gone, so
    // the row is a stray document and the lookup fails closed instead
    // of silently pinning the unrelated prefix candidate.
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)', 'sess-bg-other'],
      { stdio: 'ignore' },
    )
    if (child.pid === undefined) throw new Error('spawned child has no pid')
    try {
      await createBackgroundSession({
        id: 'bg-other',
        name: 'bg-job',
        pid: child.pid,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: 'sess-bg-other',
      })
      await createBackgroundSession({
        id: 'bg-job2',
        pid: 424242,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: 'sess-job2',
      })
      const sessionsDir = dirname(metadataPath('bg-other'))
      const intermediate = join(sessionsDir, 'bg-other.tmp')
      await rename(metadataPath('bg-other'), intermediate)
      await rename(intermediate, metadataPath('BG-other'))
      const listed = (await readdir(sessionsDir)).filter(f =>
        f.endsWith('.json'),
      )
      expect(listed).toContain('BG-other.json')
      expect(listed).not.toContain('bg-other.json')
      let caseInsensitive = false
      try {
        await stat(metadataPath('bg-other'))
        caseInsensitive = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') {
          throw error
        }
      }
      if (caseInsensitive) {
        const resolved = await resolveBackgroundSessionForWait('bg-job')
        expect(resolved.id).toBe('bg-other')
        expect(resolved.name).toBe('bg-job')
      } else {
        expect(
          await waitErrorCode(() => resolveBackgroundSessionForWait('bg-job')),
        ).toBe('metadata_malformed')
      }
    } finally {
      child.kill()
    }
  })

  // Builds the two-file alias fixture for the identity-retry tests:
  // bg-other.json and BG-other.json hold sessions for id bg-other, but
  // are different files (different inodes), so the alias read and the
  // canonical read disagree until the BG-other.json entry is repointed
  // at the canonical file. The alias spelling holds a large stored
  // command while the canonical file holds a small one. Liveness still
  // matches on the sessionId token, not the stored command.
  // Case-sensitive filesystems only (CodeRabbit #2497 review
  // 5957376769).
  async function createSplitAliasFixture(): Promise<{
    child: ReturnType<typeof spawn>
  }> {
    const child = spawn(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 60000)', 'sess-bg-other'],
      { stdio: 'ignore' },
    )
    if (child.pid === undefined) throw new Error('spawned child has no pid')
    try {
      const padding = Array.from({ length: 20000 }, () => 'x'.repeat(100))
      await createBackgroundSession({
        id: 'bg-other',
        name: 'bg-job',
        pid: child.pid,
        cwd: '/repo',
        command: ['sleep', '30', ...padding],
        sessionId: 'sess-bg-other',
      })
      await createBackgroundSession({
        id: 'bg-job2',
        pid: 424242,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: 'sess-job2',
      })
      // Hard-link the alias spelling to the created (large) row, then
      // replace the canonical path with a small session for the same
      // id/name/pid under a new inode.
      await link(metadataPath('bg-other'), metadataPath('BG-other'))
      const large = JSON.parse(
        await readFile(metadataPath('bg-other'), 'utf8'),
      ) as Record<string, unknown>
      const small = { ...large, command: ['sleep', '30'] }
      const tmp = join(dirname(metadataPath('bg-other')), 'bg-other.tmp')
      await writeFile(tmp, JSON.stringify(small))
      await rename(tmp, metadataPath('bg-other'))
    } catch (error) {
      // The caller never received the child, so it cannot clean it up:
      // stop it here and wait for the exit before reporting the setup
      // failure (CodeRabbit #2497 review 5961433156).
      child.kill()
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => resolve(), 5000)
        child.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
      throw error
    }
    return { child }
  }

  it.skipIf(CASE_INSENSITIVE_FS)(
    'still fails closed when a verified alias read and its canonical read open different files',
    async () => {
      // Regression test for CodeRabbit #2497 review 5957376769: the
      // identity-mismatch retry must not accept a row whose alias and
      // canonical reads stably open different files — re-reading the
      // enumerated path returns the same distinct identity, so the
      // lookup still fails with metadata_malformed instead of pinning
      // the row or the unrelated prefix candidate.
      const { child } = await createSplitAliasFixture()
      try {
        expect(
          await waitErrorCode(() => resolveBackgroundSessionForWait('bg-job')),
        ).toBe('metadata_malformed')
      } finally {
        child.kill()
      }
    },
  )

  it.skipIf(CASE_INSENSITIVE_FS).each(['BG-other', 'bg-other'])(
    'reports unreadable metadata when %s cannot be reread during alias verification',
    async id => {
      const { child } = await createSplitAliasFixture()
      try {
        const code = await waitErrorCode(() =>
          resolveBackgroundSessionForWait('bg-job', {
            _onAliasIdentityMismatchForTesting: async () => {
              await rm(metadataPath(id))
              await mkdir(metadataPath(id))
            },
          }),
        )
        expect(code).toBe('metadata_unreadable')
      } finally {
        child.kill()
      }
    },
  )

  it.skipIf(CASE_INSENSITIVE_FS)(
    'retries the alias check when the enumerated file is replaced between reads',
    async () => {
      // Regression test for CodeRabbit #2497 review 5957376769: when
      // replaceSessionFile renames a valid update into place between
      // the alias read and the canonical read, the two reads disagree
      // — the resolver must re-read both paths and accept the row once
      // the fresh reads agree, instead of failing with
      // metadata_malformed. The replacement and repoint happen in the
      // mismatch hook, so they land strictly between the mismatch and
      // the retry's re-reads: no timer, and the hook count proves the
      // retry path ran (CodeRabbit #2497 review 5961433156). The hook
      // replaces the canonical file with a new file first, then points
      // the alias at that replacement: a retry that refreshes only the
      // alias would compare the fresh alias identity against the stale
      // canonical one and fail this row (CodeRabbit #2497 review
      // 5963778469).
      const { child } = await createSplitAliasFixture()
      try {
        const sessionsDir = dirname(metadataPath('bg-other'))
        let mismatchHookCalls = 0
        const resolved = await resolveBackgroundSessionForWait('bg-job', {
          _onAliasIdentityMismatchForTesting: async () => {
            mismatchHookCalls++
            const replacement = join(sessionsDir, 'bg-other.tmp')
            const content = await readFile(metadataPath('bg-other'), 'utf8')
            await writeFile(replacement, content)
            await rename(replacement, metadataPath('bg-other'))
            const repoint = join(sessionsDir, 'BG-other.tmp')
            await link(metadataPath('bg-other'), repoint)
            await rename(repoint, metadataPath('BG-other'))
          },
        })
        // The hook fires only on a mismatch that is retried: exactly
        // one call proves the retry path was exercised (without the
        // retry the lookup fails with metadata_malformed).
        expect(mismatchHookCalls).toBe(1)
        expect(resolved.id).toBe('bg-other')
        expect(resolved.name).toBe('bg-job')
      } finally {
        child.kill()
      }
    },
  )

  it.skipIf(CASE_INSENSITIVE_FS)(
    'keeps one candidate when a verified alias and its canonical entry share a stored id',
    async () => {
      // Regression test for CodeRabbit #2497 review 5961433156: a
      // verified alias adds bg-other from one inode, and a metadata
      // update replaces the canonical file before the scan reads the
      // canonical entry — the two rows then carry different file
      // identities for one validated stored ID, and the lookup must
      // resolve the session instead of reporting an ambiguous name.
      // The repoint below makes the alias verify; the replacement
      // happens in the verified hook, so it lands strictly after
      // verification and before the canonical entry's read, whichever
      // entry the directory lists first.
      const { child } = await createSplitAliasFixture()
      try {
        // Repoint the alias spelling at the canonical file first, so
        // the alias check verifies: a prepared hard link to
        // bg-other.json renamed into place atomically.
        const sessionsDir = dirname(metadataPath('bg-other'))
        const repoint = join(sessionsDir, 'BG-other.tmp')
        await link(metadataPath('bg-other'), repoint)
        await rename(repoint, metadataPath('BG-other'))
        let verifiedHookCalls = 0
        const resolved = await resolveBackgroundSessionForWait('bg-job', {
          _afterAliasVerifiedForTesting: async () => {
            verifiedHookCalls++
            // Replace the canonical file with identical content under
            // a new inode, as a metadata update would.
            const replacement = join(sessionsDir, 'bg-other.tmp')
            const content = await readFile(metadataPath('bg-other'), 'utf8')
            await writeFile(replacement, content)
            await rename(replacement, metadataPath('bg-other'))
          },
        })
        // The hook fires only for the one verified alias row: exactly
        // one call proves the replacement landed between verification
        // and the canonical entry's read.
        expect(verifiedHookCalls).toBe(1)
        expect(resolved.id).toBe('bg-other')
        expect(resolved.name).toBe('bg-job')
      } finally {
        child.kill()
      }
    },
  )

  it('prefers a live ID-prefix match over a dead exact-name row', async () => {
    // Regression test for maintainer review 5948202472 (P2) on #2497:
    // a `status: running` row with no terminal fact but a dead PID must
    // not win exact-name resolution over a unique live ID-prefix match.
    // The selector 'bg-abc' is both the dead row's name and the live
    // row's ID prefix; the read-only liveness gate excludes the dead
    // row, so prefix resolution reaches the live child.
    await createBackgroundSession({
      id: 'bg-dead1',
      name: 'bg-abc',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-dead1',
    })
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
      stdio: 'ignore',
    })
    if (child.pid === undefined) throw new Error('spawned child has no pid')
    try {
      await createBackgroundSession({
        id: 'bg-abc999',
        pid: child.pid,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: 'sess-abc999',
      })
      const resolved = await resolveBackgroundSessionForWait('bg-abc')
      expect(resolved.id).toBe('bg-abc999')
      expect(resolved.status).toBe('running')
    } finally {
      child.kill()
    }
  })

  it('reports not_found for an unknown selector', async () => {
    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('nope')),
    ).toBe('not_found')
  })

  it('reports ambiguous for an ID-prefix collision', async () => {
    for (const id of ['bg-aaaa1111', 'bg-aaaa2222']) {
      await createBackgroundSession({
        id,
        pid: 424242,
        cwd: '/repo',
        command: ['sleep', '30'],
        sessionId: `sess-${id}`,
      })
    }

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('bg-aaaa')),
    ).toBe('ambiguous')
  })

  it('reports metadata_malformed for malformed exact-ID metadata', async () => {
    await createBackgroundSession({
      id: 'bg-wait-1',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })
    await writeFile(metadataPath('bg-wait-1'), '{not json')

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('bg-wait-1')),
    ).toBe('metadata_malformed')
  })

  it('reports metadata_malformed for a malformed terminal fact', async () => {
    await createBackgroundSession({
      id: 'bg-wait-1',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })
    await mkdir(join(configDir, 'bg-sessions', 'terminal'), { recursive: true })
    await writeFile(terminalFactPath('bg-wait-1', 'natural'), '{not json')

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('bg-wait-1')),
    ).toBe('metadata_malformed')
  })

  it('resolves a valid long session name in the strict wait selector', async () => {
    // Regression test for maintainer review 5942761094 (P2) on #2497:
    // a 300-char ASCII name is accepted by launch, but the speculative
    // exact-ID metadata path is 305 chars — over the 255-byte filename
    // limit — so the open fails with ENAMETOOLONG. That must read as
    // missing (a path that cannot exist), so the name scan can find the
    // session, not as unreadable metadata.
    const longName = 'a'.repeat(300)
    await createBackgroundSession({
      id: 'bg-wait-long',
      name: longName,
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-long',
    })

    expect((await resolveBackgroundSessionForWait(longName)).id).toBe(
      'bg-wait-long',
    )
  })

  it('reports metadata_unreadable for an unreadable name-resolution entry', async () => {
    await createBackgroundSession({
      id: 'bg-wait-1',
      name: 'target',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })
    await createBackgroundSession({
      id: 'bg-wait-2',
      pid: 424243,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-2',
    })
    await rm(metadataPath('bg-wait-2'))
    await mkdir(metadataPath('bg-wait-2'))

    expect(
      await waitErrorCode(() => resolveBackgroundSessionForWait('target')),
    ).toBe('metadata_unreadable')
  })

  it('reads a pinned session strictly and detects replacement', async () => {
    const session = await createBackgroundSession({
      id: 'bg-wait-1',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-1',
    })

    const pinned = await readPinnedBackgroundSessionForWait({
      id: 'bg-wait-1',
      pid: 424242,
    })
    expect(pinned.id).toBe('bg-wait-1')
    expect(pinned.status).toBe('running')

    await writeFile(
      metadataPath('bg-wait-1'),
      JSON.stringify({ ...session, pid: 999999 }),
    )
    expect(
      await waitErrorCode(() =>
        readPinnedBackgroundSessionForWait({ id: 'bg-wait-1', pid: 424242 }),
      ),
    ).toBe('metadata_replaced')

    await rm(metadataPath('bg-wait-1'))
    expect(
      await waitErrorCode(() =>
        readPinnedBackgroundSessionForWait({ id: 'bg-wait-1', pid: 424242 }),
      ),
    ).toBe('metadata_missing')
  })

  // GakrCLI deviation: this registry identifies a launch by PID plus the
  // process marker only. Upstream also keys launches on a
  // terminalFactGeneration field, which this registry does not model, so
  // the reused-PID case is covered through the marker.
  it('detects a reused PID through a changed process marker', async () => {
    const session = await createBackgroundSession({
      id: 'bg-wait-reused-pid',
      pid: 424242,
      cwd: '/repo',
      command: ['sleep', '30'],
      sessionId: 'sess-wait-generation',
      processMarker: TEST_PROCESS_MARKER,
    })
    const identity = {
      id: session.id,
      pid: session.pid,
      processMarker: session.processMarker,
    }
    await writeFile(metadataPath(session.id), JSON.stringify(session))
    expect((await readPinnedBackgroundSessionForWait(identity)).pid).toBe(session.pid)
    await writeFile(
      metadataPath(session.id),
      JSON.stringify({ ...session, processMarker: OTHER_PROCESS_MARKER }),
    )
    expect(
      await waitErrorCode(() => readPinnedBackgroundSessionForWait(identity)),
    ).toBe('metadata_replaced')
  })

  it('verifies process identity asynchronously with an abortable lookup', async () => {
    const session: BackgroundSession = {
      id: 'bg-identity',
      pid: 4242,
      cwd: '/repo',
      status: 'running',
      startedAt: '2026-07-01T08:00:00.000Z',
      updatedAt: '2026-07-01T08:00:00.000Z',
      sessionId: 'conversation-identity',
      command: ['node', 'gakrcli', '1642'],
      stdoutLogPath: '/tmp/stdout.log',
      stderrLogPath: '/tmp/stderr.log',
    }

    const matches = await verifyBackgroundSessionProcessIdentityAsync(session, {
      isProcessAlive: () => true,
      getProcessCommandAsync: async () => 'node gakrcli 1642 --serve',
    })
    expect(matches.state).toBe('matches')

    const mismatch = await verifyBackgroundSessionProcessIdentityAsync(session, {
      isProcessAlive: () => true,
      getProcessCommandAsync: async () => 'node gakrcli 16420 --serve',
    })
    expect(mismatch.state).toBe('mismatch')

    const unreadable = await verifyBackgroundSessionProcessIdentityAsync(session, {
      isProcessAlive: () => true,
      getProcessCommandAsync: async () => null,
    })
    expect(unreadable.state).toBe('unreadable')

    const notRunning = await verifyBackgroundSessionProcessIdentityAsync(session, {
      isProcessAlive: () => false,
      getProcessCommandAsync: async () => {
        throw new Error('lookup must not run for a dead process')
      },
    })
    expect(notRunning.state).toBe('not-running')
  })

  it('reports aborted when the async identity lookup aborts', async () => {
    const session: BackgroundSession = {
      id: 'bg-identity',
      pid: 4242,
      cwd: '/repo',
      status: 'running',
      startedAt: '2026-07-01T08:00:00.000Z',
      updatedAt: '2026-07-01T08:00:00.000Z',
      sessionId: 'conversation-identity',
      command: ['node', 'gakrcli', '1642'],
      stdoutLogPath: '/tmp/stdout.log',
      stderrLogPath: '/tmp/stderr.log',
    }
    const controller = new AbortController()
    const entered = Promise.withResolvers<void>()
    const verification = verifyBackgroundSessionProcessIdentityAsync(session, {
      isProcessAlive: () => true,
      getProcessCommandAsync: async (_pid, { signal }) => {
        return await new Promise<never>((_, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
          entered.resolve()
        })
      },
      signal: controller.signal,
    })
    expect(await Promise.race([entered.promise.then(() => true), verification.then(() => false)])).toBe(true)
    controller.abort()
    const aborted = await verification
    expect(aborted.state).toBe('aborted')
  })
})
