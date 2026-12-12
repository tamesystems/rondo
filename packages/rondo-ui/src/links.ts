/** Stands in for the page's address, so a relative link can still be checked. */
const BASE_URL = 'https://e1-pages.invalid/'

/**
 * Links from JD Edwards are external data, so one must not be able to run as a `javascript:` URL
 * when clicked. Returns undefined for anything but a web link.
 */
export function webLink(text: string): string | undefined {
  const trimmed = text.trim()
  if (trimmed === '' || !URL.canParse(trimmed, BASE_URL)) {
    return undefined
  }
  const { protocol } = new URL(trimmed, BASE_URL)
  return protocol === 'http:' || protocol === 'https:' ? trimmed : undefined
}
