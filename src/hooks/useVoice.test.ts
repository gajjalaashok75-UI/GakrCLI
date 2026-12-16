import { describe, expect, test } from 'bun:test'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import {
  FIRST_PRESS_FALLBACK_MS,
  computeLevel,
  normalizeLanguageForSTT,
} from './useVoice.js'

describe('normalizeLanguageForSTT', () => {
  test('maps language names to BCP-47 codes', () => {
    expect(normalizeLanguageForSTT('English').code).toBe('en')
    expect(normalizeLanguageForSTT('spanish').code).toBe('es')
    expect(normalizeLanguageForSTT('日本語').code).toBe('ja')
  })

  test('passes through a supported code', () => {
    expect(normalizeLanguageForSTT('de').code).toBe('de')
  })

  test('empty input falls back to the default without a warning', () => {
    const result = normalizeLanguageForSTT(undefined)
    expect(result.code).toBe('en')
    expect(result.fellBackFrom).toBeUndefined()
  })

  test('unsupported input falls back and reports the original value', () => {
    const result = normalizeLanguageForSTT('klingon')
    expect(result.code).toBe('en')
    expect(result.fellBackFrom).toBe('klingon')
  })
})

describe('computeLevel', () => {
  test('silence is 0', () => {
    expect(computeLevel(Buffer.alloc(3200))).toBe(0)
  })

  test('a loud tone is well above the speech threshold', () => {
    const buf = Buffer.alloc(3200)
    for (let i = 0; i < 1600; i++) {
      buf.writeInt16LE(Math.round(0.5 * 32767 * Math.sin((2 * Math.PI * 440 * i) / 16000)), i * 2)
    }
    expect(computeLevel(buf)).toBeGreaterThan(0.05)
  })

  test('an empty buffer does not throw', () => {
    expect(computeLevel(Buffer.alloc(0))).toBe(0)
  })
})

describe('hold-to-talk timing', () => {
  test('first press falls back to release after a bounded delay', () => {
    expect(FIRST_PRESS_FALLBACK_MS).toBe(2000)
  })
})

describe('voice sources carry no cloud transport', () => {
  const roots = [
    'src/voice/stt',
    'src/components/Voice',
    'src/commands/voice',
  ]
  const files: string[] = []
  for (const root of roots) {
    const rootAbs = join(process.cwd(), root)
    const entries = readdirSync(rootAbs, {
      withFileTypes: true,
      recursive: true,
    })
    for (const entry of entries) {
      if (!entry.isFile()) continue
      if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue
      const parent = entry.parentPath ?? rootAbs
      files.push(join(parent, entry.name))
    }
  }
  for (const extra of [
    'src/hooks/useVoice.ts',
    'src/hooks/useVoiceIntegration.tsx',
    'src/hooks/useVoiceEnabled.ts',
    'src/services/voice.ts',
    'src/voice/voiceModeEnabled.ts',
  ]) {
    files.push(join(process.cwd(), extra))
  }

  test('no Doubao or Anthropic voice_stream imports remain', () => {
    const offenders: string[] = []
    for (const file of files) {
      if (file.includes('.test.')) continue
      const text = readFileSync(file, 'utf8')
      if (/doubaoSTT|voiceStreamSTT|voiceKeyterms|connectVoiceStream|connectDoubaoStream/.test(text)) {
        offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  })

  test('the account gate is gone from the voice path', () => {
    const text = readFileSync(
      join(process.cwd(), 'src/commands/voice/index.ts'),
      'utf8',
    )
    expect(text).not.toContain('availability')
    expect(text).toContain('isVoiceGrowthBookEnabled')
    expect(text).toContain('isVoiceModeEnabled')
  })
})
