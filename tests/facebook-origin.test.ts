import { describe, expect, it } from 'vitest'
import { isTrustedFacebookOrigin } from '../app/lib/facebook-origin'

describe('origem do evento do Embedded Signup', () => {
  it('aceita subdominios HTTPS oficiais usados pela Meta', () => {
    expect(isTrustedFacebookOrigin('https://www.facebook.com')).toBe(true)
    expect(isTrustedFacebookOrigin('https://web.facebook.com')).toBe(true)
    expect(isTrustedFacebookOrigin('https://business.facebook.com')).toBe(true)
  })

  it('recusa origens parecidas, inseguras ou invalidas', () => {
    expect(isTrustedFacebookOrigin('https://facebook.com.evil.example')).toBe(false)
    expect(isTrustedFacebookOrigin('http://business.facebook.com')).toBe(false)
    expect(isTrustedFacebookOrigin('not-an-origin')).toBe(false)
  })
})
