import { describe, expect, test } from 'bun:test'
import { shouldEnableGakrCLIInChromeSkill } from './gakrcliInChromeAccess.js'

describe('shouldEnableGakrCLIInChromeSkill', () => {
  test('requires both an active chrome surface and subscriber access', () => {
    expect(
      shouldEnableGakrCLIInChromeSkill({
        chromeActive: true,
        hasGakrCLIInChromeAccess: true,
      }),
    ).toBe(true)

    expect(
      shouldEnableGakrCLIInChromeSkill({
        chromeActive: true,
        hasGakrCLIInChromeAccess: false,
      }),
    ).toBe(false)

    expect(
      shouldEnableGakrCLIInChromeSkill({
        chromeActive: false,
        hasGakrCLIInChromeAccess: true,
      }),
    ).toBe(false)
  })
})
