export function isTrustedFacebookOrigin(origin: string): boolean {
  try {
    const url = new URL(origin)
    return url.protocol === 'https:' &&
      (url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com'))
  } catch {
    return false
  }
}
